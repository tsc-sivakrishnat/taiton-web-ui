const { pool } = require('../../resources/connection');
const catalogService = require('./catalog.service');
const config = require('../../config');
const logger = require('../../utils/logger');

const ROUTE_ALIASES = {
  '/index': '/',
  '/home': '/',
  '/about': '/about-us',
  '/operations': '/operations-logistics',
  '/catalogue': '/catalogues',
  '/catalogue-viewer': '/catalogue-view',
  '/category': '/product-category',
  '/awards-achievements': '/awards',
  '/exhibitions-events': '/events',
  '/articles': '/blogs',
  '/blogs-preview': '/blogs',
  '/blog-preview': '/blog-detail',
  '/team': '/our-team',
  '/contact': '/contact-us',
};

const TAB_LOGO_FALLBACK = '/02%20-%20Copy%20-%20Copy.png';

const DEFAULT_FALLBACK_SEO = {
  title: 'TAITON - Architectural Hardware Solutions',
  description:
    'TAITON Architectural Hardware offers premium glass solutions, automatic doors, digital locks, sliding folding systems, shower cubicles, and innovative space hardware.',
  focusKeywords: 'architectural hardware, glass fittings, sliding systems, digital locks',
  keywords: 'TAITON, floor springs, patch fittings, shower enclosures, automatic doors',
  ogImage: TAB_LOGO_FALLBACK,
  ogImageAlt: 'TAITON Architectural Hardware Logo',
  robots: 'index, follow',
  schemaType: 'WebSite',
};

function normalizeRouteCandidates(rawPath = '/') {
  let clean = String(rawPath || '/').split('?')[0].split('#')[0].trim().toLowerCase();
  clean = clean.replace(/\.html$/i, '');
  if (!clean || clean === '/') {
    return ['/', 'home', 'index', '/home', '/index'];
  }
  if (!clean.startsWith('/')) clean = `/${clean}`;
  const trimmed = clean.replace(/\/+$/, '') || '/';
  const alias = ROUTE_ALIASES[trimmed];
  const reverseAliases = Object.entries(ROUTE_ALIASES)
    .filter(([, target]) => target === trimmed)
    .map(([src]) => src);
  const paths = Array.from(new Set([trimmed, alias, ...reverseAliases].filter(Boolean)));
  const candidates = [];
  for (const p of paths) {
    candidates.push(p);
    if (p !== '/') {
      candidates.push(p.replace(/^\/+/, ''));
    }
  }
  return Array.from(new Set(candidates));
}

function encodePathSpaces(pathStr) {
  return String(pathStr || '').replace(/ /g, '%20');
}

function toAbsoluteUrl(maybePath, origin) {
  if (!maybePath) return '';
  const val = String(maybePath).trim();
  if (!val) return '';
  if (val.includes('/uploads/')) {
    const uploadPath = encodePathSpaces(val.substring(val.indexOf('/uploads/')));
    const cpanelBase = (config.cpanelBaseUrl || '').replace(/\/+$/, '');
    if (cpanelBase) return `${cpanelBase}${uploadPath}`;
    return origin ? `${origin.replace(/\/+$/, '')}${uploadPath}` : uploadPath;
  }
  if (val.startsWith('uploads/')) {
    const uploadPath = encodePathSpaces(val);
    const cpanelBase = (config.cpanelBaseUrl || '').replace(/\/+$/, '');
    if (cpanelBase) return `${cpanelBase}/${uploadPath}`;
    return origin ? `${origin.replace(/\/+$/, '')}/${uploadPath}` : `/${uploadPath}`;
  }
  if (val.startsWith('http://') || val.startsWith('https://') || val.startsWith('data:')) return encodePathSpaces(val);
  const safePath = encodePathSpaces(val.startsWith('/') ? val : `/${val}`);
  if (!origin) return safePath;
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}${safePath}`;
}

function firstJsonImg(raw) {
  if (!raw) return '';
  if (Array.isArray(raw)) return String(raw[0] || '').trim();
  const s = String(raw).trim();
  if (!s) return '';
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed) && parsed[0]) return String(parsed[0]).trim();
    } catch (_) { /* ignore */ }
  }
  return s;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

class SeoService {
  _orgClause(col = 'org_code', orgCode = config.orgCode) {
    const clean = String(orgCode || 'taiton').trim().toLowerCase();
    if (!clean || clean === 'tait' || clean === 'taiton' || clean === 'org_taiton' || clean === 'techtrole') {
      return { clause: `LOWER(${col}) IN ('tait', 'taiton', 'org_taiton')`, params: [] };
    }
    return { clause: `LOWER(${col}) = LOWER(?)`, params: [clean] };
  }

  async _findSeoRow(candidates, orgCode = config.orgCode) {
    if (!candidates || candidates.length === 0) return null;
    const placeholders = candidates.map(() => '?').join(', ');
    const org = this._orgClause('org_code', orgCode);
    const [rows] = await pool.query(
      `SELECT id, org_code, route_id, route_ext, title, description, focus_keywords, keywords,
              img, img_alt, related_products, robot, canonical_url, og_title, og_description,
              schema_type, status, view, is_page_seo
       FROM tb_web_seo
       WHERE LOWER(TRIM(route_ext)) IN (${placeholders})
         AND ${org.clause}
         AND (status IS NULL OR LOWER(status) IN ('live', 'active'))
         AND (view IS NULL OR LOWER(view) != 'hide')
       ORDER BY is_page_seo DESC, id DESC
       LIMIT 1`,
      [...candidates.map((c) => String(c).toLowerCase()), ...org.params]
    );
    return rows.length > 0 ? rows[0] : null;
  }

  async getSeoForRequest({ route = '/', query = {}, orgCode = config.orgCode, origin = '' } = {}) {
    const cleanOrg = orgCode;
    const rawRoute = String(route || '/');
    const [pathOnly, rawQueryStr] = rawRoute.split('?');
    const parsedQuery = { ...query };
    if (rawQueryStr) {
      const usp = new URLSearchParams(rawQueryStr);
      for (const [k, v] of usp.entries()) {
        if (parsedQuery[k] === undefined) parsedQuery[k] = v;
      }
    }

    const candidates = normalizeRouteCandidates(pathOnly);
    const canonicalPath = candidates[0] || '/';

    let row = null;
    let entityFallback = null;

    // Detect clean slug-style paths: /product/:slug, /products/:slug, /product-detail/:slug, /blog/:slug, /blogs/:slug, /blog-detail/:slug, /product-list/:slug, /product-category/:slug, /category/:slug
    const cleanPathLower = pathOnly.split('?')[0].replace(/\/+$/, '').toLowerCase();
    let entityRouteType = canonicalPath;
    let routeSlugArg = '';
    const productSlugMatch = cleanPathLower.match(/^\/(?:product|products|product-detail)\/([^/]+)$/);
    const blogSlugMatch = cleanPathLower.match(/^\/(?:blog|blogs|blog-detail)\/([^/]+)$/);
    const catSlugMatch = cleanPathLower.match(/^\/(?:product-list|product-category|category)\/([^/]+)$/);

    if (productSlugMatch) {
      entityRouteType = '/product-detail';
      routeSlugArg = decodeURIComponent(productSlugMatch[1]);
    } else if (blogSlugMatch) {
      entityRouteType = '/blog-detail';
      routeSlugArg = decodeURIComponent(blogSlugMatch[1]);
    } else if (catSlugMatch) {
      entityRouteType = '/product-category';
      routeSlugArg = decodeURIComponent(catSlugMatch[1]);
    }

    try {
      // 1. Check entity-specific SEO for deep-link detail pages
      if (entityRouteType === '/blog-detail' && (parsedQuery.id || parsedQuery.slug || routeSlugArg)) {
        const key = parsedQuery.id || parsedQuery.slug || routeSlugArg;
        const detail = await catalogService.getBlogDetail(key, cleanOrg);
        if (detail?.blog) {
          const b = detail.blog;
          row = await this._findSeoRow([`blog-${b.id}`, `post-${b.id}`, String(b.id)], cleanOrg);
          entityFallback = {
            title: `${b.title} | TAITON Blogs`,
            description: b.description || b.introduction || DEFAULT_FALLBACK_SEO.description,
            keywords: [b.category, b.subCategory, b.subSubCategory, b.title].filter(Boolean).join(', '),
            img: b.mainImage || b.eventThumbnail || b.awardCertificateImage || '',
            imgAlt: b.imageAltText || b.title,
            ogType: 'article',
            schemaType: 'BlogPosting',
          };
        }
      } else if (
        entityRouteType === '/product-detail' &&
        (parsedQuery.code || parsedQuery.slug || parsedQuery.id || parsedQuery.sku || routeSlugArg)
      ) {
        const pdtKey = String(parsedQuery.code || parsedQuery.slug || parsedQuery.id || parsedQuery.sku || routeSlugArg).trim();
        const colorKey = String(parsedQuery.color || parsedQuery.colour || parsedQuery.variant || '').trim();
        const isNum = /^\d+$/.test(pdtKey);
        const orgP = this._orgClause('p.org_code', cleanOrg);
        const [pRows] = await pool.query(
          `SELECT p.id, p.product, p.pdt_code, p.url_slug, p.primary_img, info.\`desc\`, info.pdt_imgs,
                  (SELECT NULLIF(TRIM(v.primary_img), '') FROM tb_pdt_variants v WHERE v.pdt_id = p.id AND v.primary_img IS NOT NULL AND TRIM(v.primary_img) != '' AND (v.status IS NULL OR TRIM(v.status) = '' OR LOWER(TRIM(v.status)) IN ('live', 'active', '1')) ORDER BY (CASE WHEN ? != '' AND (LOWER(TRIM(COALESCE(v.colour, ''))) = LOWER(?) OR LOWER(TRIM(COALESCE(v.name, ''))) = LOWER(?) OR LOWER(TRIM(COALESCE(v.var_code, ''))) = LOWER(?)) THEN 0 ELSE 1 END) ASC, v.sort_order ASC, v.id ASC LIMIT 1) AS variant_img,
                  (SELECT v.imgs FROM tb_pdt_variants v WHERE v.pdt_id = p.id AND v.imgs IS NOT NULL AND TRIM(v.imgs) != '' AND (v.status IS NULL OR TRIM(v.status) = '' OR LOWER(TRIM(v.status)) IN ('live', 'active', '1')) ORDER BY (CASE WHEN ? != '' AND (LOWER(TRIM(COALESCE(v.colour, ''))) = LOWER(?) OR LOWER(TRIM(COALESCE(v.name, ''))) = LOWER(?) OR LOWER(TRIM(COALESCE(v.var_code, ''))) = LOWER(?)) THEN 0 ELSE 1 END) ASC, v.sort_order ASC, v.id ASC LIMIT 1) AS variant_imgs
           FROM tb_pdt_products p
           LEFT JOIN tb_pdt_product_info info ON info.pdt_id = p.id
           WHERE (p.pdt_code = ? OR p.id = ? OR LOWER(p.url_slug) = LOWER(?)
                  OR p.id = (SELECT v2.pdt_id FROM tb_pdt_variants v2 WHERE LOWER(v2.url_slug) = LOWER(?) AND (v2.status IS NULL OR TRIM(v2.status) = '' OR LOWER(TRIM(v2.status)) IN ('live', 'active', '1')) LIMIT 1))
             AND ${orgP.clause}
             AND LOWER(TRIM(COALESCE(p.status, ''))) = 'live'
           ORDER BY p.id DESC
           LIMIT 1`,
          [
            colorKey, colorKey, colorKey, colorKey,
            colorKey, colorKey, colorKey, colorKey,
            pdtKey, isNum ? Number(pdtKey) : -1, pdtKey, pdtKey,
            ...orgP.params,
          ]
        );
        if (pRows.length > 0) {
          const p = pRows[0];
          row = await this._findSeoRow([`prd-${p.id}`, String(p.id), p.url_slug || ''].filter(Boolean), cleanOrg);
          const resolvedPdtImg =
            firstJsonImg(p.variant_img) ||
            firstJsonImg(p.primary_img) ||
            firstJsonImg(p.pdt_imgs) ||
            firstJsonImg(p.variant_imgs) ||
            '';
          entityFallback = {
            title: `${p.product}${p.pdt_code ? ` (${p.pdt_code})` : ''} | TAITON`,
            description: p.desc || `${p.product} — TAITON Architectural Hardware`,
            keywords: `${p.product}, ${p.pdt_code || ''}, TAITON architectural hardware`,
            img: resolvedPdtImg,
            imgAlt: p.product,
            ogType: 'product',
            schemaType: 'Product',
          };
        } else if (isNum) {
          row = await this._findSeoRow([`prd-${pdtKey}`, pdtKey], cleanOrg);
        }
      } else if (
        (entityRouteType === '/product-category' || entityRouteType === '/product-list') &&
        (
          parsedQuery.subSubCatId ||
          parsedQuery.subSubId ||
          parsedQuery.subSub ||
          parsedQuery.subId ||
          parsedQuery.subCatId ||
          parsedQuery.sub_id ||
          parsedQuery.sub ||
          parsedQuery.catId ||
          parsedQuery.cat_id ||
          parsedQuery.cat ||
          parsedQuery.id ||
          routeSlugArg
        )
      ) {
        const catKey = String(
          parsedQuery.subSubCatId ||
          parsedQuery.subSubId ||
          parsedQuery.subSub ||
          parsedQuery.subId ||
          parsedQuery.subCatId ||
          parsedQuery.sub_id ||
          parsedQuery.sub ||
          parsedQuery.catId ||
          parsedQuery.cat_id ||
          parsedQuery.cat ||
          parsedQuery.id ||
          routeSlugArg
        ).trim();
        const isNum = /^\d+$/.test(catKey);
        const orgC = this._orgClause('org_code', cleanOrg);
        const [cRows] = await pool.query(
          `SELECT id, category, url_slug, description, img, banner_img
           FROM tb_pdt_categories
           WHERE (id = ? OR LOWER(url_slug) = LOWER(?) OR category LIKE ?)
             AND ${orgC.clause}
             AND LOWER(TRIM(COALESCE(status, ''))) IN ('live', 'active')
           ORDER BY (CASE WHEN id = ? THEN 0 WHEN LOWER(url_slug) = LOWER(?) THEN 1 ELSE 2 END), id DESC
           LIMIT 1`,
          [isNum ? Number(catKey) : -1, catKey, `%${catKey.replace(/-/g, ' ')}%`, ...orgC.params, isNum ? Number(catKey) : -1, catKey]
        );
        if (cRows.length > 0) {
          const c = cRows[0];
          row = await this._findSeoRow([`cat-${c.id}`, `subcat-${c.id}`, `s2c-${c.id}`, c.url_slug || ''].filter(Boolean), cleanOrg);
          entityFallback = {
            title: `${c.category} | TAITON Architectural Hardware`,
            description: c.description || `Explore TAITON ${c.category} architectural hardware solutions.`,
            keywords: `${c.category}, architectural hardware, TAITON`,
            img: firstJsonImg(c.img) || '',
            fallbackImg: firstJsonImg(c.banner_img) || '',
            imgAlt: c.category,
            ogType: 'website',
            schemaType: 'CollectionPage',
          };
        }
      } else if (entityRouteType === '/catalogue-view' && parsedQuery.id) {
        const orgCt = this._orgClause('org_code', cleanOrg);
        const [catgRows] = await pool.query(
          `SELECT id, name AS title, thumbnail_img, image_1
           FROM tb_web_catalogs
           WHERE id = ?
             AND ${orgCt.clause}
             AND LOWER(TRIM(COALESCE(status, ''))) IN ('live', 'active')
           LIMIT 1`,
          [Number(parsedQuery.id) || 0, ...orgCt.params]
        );
        if (catgRows.length > 0) {
          const ct = catgRows[0];
          entityFallback = {
            title: `${ct.title || 'Catalogue'} | TAITON Catalogues`,
            description: `Explore ${ct.title || 'TAITON Product Catalogue'} interactive PDF & flipbook.`,
            keywords: `${ct.title || 'Catalogue'}, TAITON architectural hardware`,
            img: firstJsonImg(ct.thumbnail_img) || firstJsonImg(ct.image_1) || '',
            imgAlt: ct.title || 'TAITON Catalogue',
            ogType: 'website',
            schemaType: 'WebPage',
          };
        }
      }

      // 2. Fallback to page-level SEO row in tb_web_seo
      if (!row) {
        row = await this._findSeoRow(candidates, cleanOrg);
      }
    } catch (e) {
      logger.warn('SeoService.getSeoForRequest fallback:', e.message);
    }

    const baseOrigin = origin ? origin.replace(/\/+$/, '') : '';
    const keptQueryEntries = Object.entries(parsedQuery).filter(
      ([k, v]) => v !== undefined && v !== '' && !['route', 'path', 'org_code'].includes(k)
    );
    const rebuiltSearch = keptQueryEntries.length > 0
      ? `?${new URLSearchParams(keptQueryEntries.map(([k, v]) => [k, String(v)])).toString()}`
      : '';
    const fullCurrentUrl = baseOrigin
      ? `${baseOrigin}${pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`}${rebuiltSearch}`
      : `${canonicalPath}${rebuiltSearch}`;

    const title = row?.title || entityFallback?.title || DEFAULT_FALLBACK_SEO.title;
    const description = row?.description || entityFallback?.description || DEFAULT_FALLBACK_SEO.description;
    const focusKeywords = row?.focus_keywords || entityFallback?.focusKeywords || DEFAULT_FALLBACK_SEO.focusKeywords;
    const secondaryKeywords = row?.keywords || entityFallback?.keywords || DEFAULT_FALLBACK_SEO.keywords;
    const combinedKeywords = [focusKeywords, secondaryKeywords].filter(Boolean).join(', ');
    const ogTitle = row?.og_title || entityFallback?.title || title;
    const ogDescription = row?.og_description || entityFallback?.description || description;
    const rawImg = entityFallback?.img || row?.img || entityFallback?.fallbackImg || DEFAULT_FALLBACK_SEO.ogImage;
    const ogImage = toAbsoluteUrl(rawImg, baseOrigin);
    const ogImageAlt = row?.img_alt || entityFallback?.imgAlt || ogTitle;
    const canonicalUrl = row?.canonical_url
      ? (row.canonical_url.startsWith('http') ? row.canonical_url : toAbsoluteUrl(row.canonical_url, baseOrigin))
      : fullCurrentUrl;
    const robots = row?.robot || DEFAULT_FALLBACK_SEO.robots;
    const schemaType = row?.schema_type || entityFallback?.schemaType || 'WebPage';
    const ogType = entityFallback?.ogType || (canonicalPath === '/blogs' ? 'blog' : 'website');

    return {
      matched: Boolean(row || entityFallback),
      route: canonicalPath,
      title,
      description,
      focusKeywords,
      secondaryKeywords,
      keywords: combinedKeywords,
      ogTitle,
      ogDescription,
      ogImage,
      ogImageAlt,
      ogType,
      url: fullCurrentUrl,
      canonicalUrl,
      robots,
      schemaType,
    };
  }

  injectMetaIntoHtml(html, seo, { includeBodyFallback = false } = {}) {
    if (!html || !seo) return html;
    const safeTitle = escapeHtml(seo.title);
    const safeDesc = escapeHtml(seo.description);
    const safeKeywords = escapeHtml(seo.keywords);
    const safeOgTitle = escapeHtml(seo.ogTitle);
    const safeOgDesc = escapeHtml(seo.ogDescription);
    const safeOgImg = escapeHtml(seo.ogImage);
    const safeOgImgAlt = escapeHtml(seo.ogImageAlt);
    const safeUrl = escapeHtml(seo.url);
    const safeCanonical = escapeHtml(seo.canonicalUrl || seo.url);
    const safeRobots = escapeHtml(seo.robots);
    const safeOgType = escapeHtml(seo.ogType || 'website');

    const jsonLd = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': seo.schemaType || 'WebPage',
      name: seo.title,
      description: seo.description,
      url: seo.canonicalUrl || seo.url,
      ...(seo.ogImage ? { image: seo.ogImage } : {}),
      publisher: {
        '@type': 'Organization',
        name: 'TAITON Architectural Hardware',
      },
    }).replace(/</g, '\\u003c');

    const seoTags = [
      `<meta name="keywords" content="${safeKeywords}" />`,
      `<meta name="robots" content="${safeRobots}" />`,
      safeCanonical ? `<link rel="canonical" href="${safeCanonical}" />` : '',
      `<meta property="og:site_name" content="TAITON Architectural Hardware" />`,
      `<meta property="og:type" content="${safeOgType}" />`,
      `<meta property="og:title" content="${safeOgTitle}" />`,
      `<meta property="og:description" content="${safeOgDesc}" />`,
      safeUrl ? `<meta property="og:url" content="${safeUrl}" />` : '',
      safeOgImg ? `<meta property="og:image" content="${safeOgImg}" />` : '',
      safeOgImgAlt ? `<meta property="og:image:alt" content="${safeOgImgAlt}" />` : '',
      `<meta name="twitter:card" content="${safeOgImg ? 'summary_large_image' : 'summary'}" />`,
      `<meta name="twitter:title" content="${safeOgTitle}" />`,
      `<meta name="twitter:description" content="${safeOgDesc}" />`,
      safeOgImg ? `<meta name="twitter:image" content="${safeOgImg}" />` : '',
      `<script type="application/ld+json">${jsonLd}</script>`,
    ]
      .filter(Boolean)
      .join('\n  ');

    let updated = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`);
    updated = updated
      .replace(/<meta\s+(?:property|name)=["'](?:og:|twitter:|keywords|robots)[^"']*["'][^>]*>\s*/gi, '')
      .replace(/<link\s+rel=["']canonical["'][^>]*>\s*/gi, '');
    if (/<meta\s+name=["']description["'][\s\S]*?>/i.test(updated)) {
      updated = updated.replace(
        /<meta\s+name=["']description["'][\s\S]*?>/i,
        `<meta name="description" content="${safeDesc}" />`
      );
    } else {
      updated = updated.replace(/<\/head>/i, `  <meta name="description" content="${safeDesc}" />\n</head>`);
    }

    updated = updated.replace(/<\/head>/i, `  ${seoTags}\n</head>`);

    if (includeBodyFallback) {
      const safeBodyKw = seo.keywords ? `<p style="font-size:13px;color:#475569;margin-top:8px;">${safeKeywords}</p>` : '';
      const ssrFallbackHtml = `<div id="root"><main style="max-width:960px;margin:48px auto;padding:24px;font-family:Inter,sans-serif;color:#0f172a;"><h1>${safeTitle}</h1><p style="font-size:15px;line-height:1.6;color:#334155;">${safeDesc}</p>${safeBodyKw}<nav aria-label="Primary sections" style="margin-top:16px;display:flex;gap:14px;flex-wrap:wrap;font-size:14px;"><a href="/">Home</a><a href="/products">Products</a><a href="/catalogues">Catalogues</a><a href="/about">About Us</a><a href="/blogs">Blogs</a><a href="/contact-us">Contact Us</a></nav></main></div>`;
      updated = updated.replace(/<div\s+id=["']root["']\s*><\/div>/i, ssrFallbackHtml);
    }
    return updated;
  }

  async generateSitemapXml(origin = '', orgCode = config.orgCode) {
    const cleanOrigin = origin.replace(/\/+$/, '');
    const urls = [];
    const seen = new Set();

    const addUrl = (locPath, lastmod = null, priority = '0.7', changefreq = 'weekly') => {
      const normalized = locPath.startsWith('/') ? locPath : `/${locPath}`;
      if (seen.has(normalized)) return;
      seen.add(normalized);
      urls.push({
        loc: `${cleanOrigin}${normalized === '/' ? '/' : normalized}`,
        lastmod: lastmod ? new Date(lastmod).toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
        priority,
        changefreq,
      });
    };

    const corePublicRoutes = [
      { path: '/', priority: '1.0', changefreq: 'daily' },
      { path: '/about', priority: '0.8', changefreq: 'monthly' },
      { path: '/products', priority: '0.9', changefreq: 'daily' },
      { path: '/new-arrivals', priority: '0.8', changefreq: 'weekly' },
      { path: '/product-category', priority: '0.8', changefreq: 'weekly' },
      { path: '/catalogues', priority: '0.8', changefreq: 'weekly' },
      { path: '/explore-spaces', priority: '0.75', changefreq: 'weekly' },
      { path: '/experience-center', priority: '0.75', changefreq: 'monthly' },
      { path: '/operations', priority: '0.7', changefreq: 'monthly' },
      { path: '/awards', priority: '0.7', changefreq: 'monthly' },
      { path: '/exhibitions-events', priority: '0.75', changefreq: 'weekly' },
      { path: '/blogs', priority: '0.85', changefreq: 'daily' },
      { path: '/videos', priority: '0.75', changefreq: 'weekly' },
      { path: '/careers', priority: '0.7', changefreq: 'weekly' },
      { path: '/our-team', priority: '0.7', changefreq: 'monthly' },
      { path: '/contact-us', priority: '0.8', changefreq: 'monthly' },
    ];

    try {
      const org = this._orgClause('org_code', orgCode);
      const noIndexSet = new Set();
      const [pageRows] = await pool.query(
        `SELECT route_ext, synced_at, robot
         FROM tb_web_seo
         WHERE is_page_seo = 1
           AND ${org.clause}
           AND (status IS NULL OR LOWER(status) IN ('live', 'active'))
           AND (view IS NULL OR LOWER(view) != 'hide')`,
        org.params
      );
      for (const r of pageRows) {
        const p = r.route_ext || '/';
        if (String(r.robot || '').toLowerCase().includes('noindex')) {
          noIndexSet.add(p.startsWith('/') ? p : `/${p}`);
          continue;
        }
        addUrl(p, r.synced_at, p === '/' ? '1.0' : '0.8', p === '/' ? 'daily' : 'weekly');
      }

      for (const rt of corePublicRoutes) {
        if (!noIndexSet.has(rt.path)) {
          addUrl(rt.path, null, rt.priority, rt.changefreq);
        }
      }

      const [cats] = await pool.query(
        `SELECT id, parent_id, type, synced_at FROM tb_pdt_categories
         WHERE ${org.clause} AND LOWER(status) IN ('live', 'active')`,
        org.params
      );
      for (const c of cats) {
        const isRoot = !Number(c.parent_id) && !['sc', 's2c'].includes(String(c.type || '').toLowerCase());
        addUrl(
          isRoot ? `/product-category?catId=${c.id}` : `/product-list?catId=${c.id}`,
          c.synced_at,
          '0.75',
          'weekly'
        );
      }

      const [pdts] = await pool.query(
        `SELECT id, pdt_code, synced_at FROM tb_pdt_products
         WHERE ${org.clause} AND LOWER(status) IN ('live', 'active')`,
        org.params
      );
      for (const p of pdts) {
        const pdtKey = encodeURIComponent(p.pdt_code || String(p.id));
        addUrl(`/product-detail?code=${pdtKey}`, p.synced_at, '0.8', 'weekly');
      }

      try {
        const catalogQueries = require('../queries/catalog.queries');
        await catalogQueries.ensureBlogsColumns();
      } catch (_) {}
      const [blogs] = await pool.query(
        `SELECT id, synced_at FROM tb_web_blogs
         WHERE ${org.clause}
           AND LOWER(status) IN ('live', 'active')
           AND (view IS NULL OR LOWER(TRIM(view)) != 'hide')`,
        org.params
      );
      for (const b of blogs) {
        addUrl(`/blog-detail?id=${b.id}`, b.synced_at, '0.7', 'weekly');
      }

      const [catalogs] = await pool.query(
        `SELECT id, synced_at FROM tb_web_catalogs
         WHERE ${org.clause} AND LOWER(status) IN ('live', 'active')`,
        org.params
      );
      for (const ct of catalogs) {
        addUrl(`/catalogue-view?id=${ct.id}`, ct.synced_at, '0.7', 'monthly');
      }
    } catch (e) {
      logger.warn('SeoService.generateSitemapXml error:', e.message);
      for (const rt of corePublicRoutes) {
        addUrl(rt.path, null, rt.priority, rt.changefreq);
      }
    }

    if (urls.length === 0) {
      addUrl('/', null, '1.0', 'daily');
    }

    const xmlItems = urls
      .map(
        (u) =>
          `  <url>\n    <loc>${escapeHtml(u.loc)}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
      )
      .join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xmlItems}\n</urlset>`;
  }
}

module.exports = new SeoService();
