const uiLayoutQueries = require('../queries/uiLayout.queries');
const catalogQueries = require('../queries/catalog.queries');
const catalogService = require('./catalog.service');
const { pool } = require('../../resources/connection');
const config = require('../../config');
const logger = require('../../utils/logger');

function extractYouTubeThumbUrl(rawUrl) {
  if (!rawUrl) return '';
  const match = String(rawUrl).trim().match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|youtube\.com\/embed\/|youtube\.com\/live\/)([A-Za-z0-9_-]{6,})/i);
  return match && match[1] ? `https://img.youtube.com/vi/${match[1]}/hqdefault.jpg` : '';
}

class UiLayoutService {
  /**
   * Retrieve published component configurations for a page
   */
  async getPublishedPageConfig(orgCode = config.orgCode, pageSlug = 'home') {
    const cleanOrg = orgCode;
    const pageRouteId = await uiLayoutQueries.getPageRouteId(pageSlug);

    const rows = await uiLayoutQueries.getPublishedPageConfig(cleanOrg, pageRouteId);

    const components = {};
    for (const r of rows) {
      if (components[r.component_key]) continue;
      let parsed = null;
      try {
        parsed = typeof r.content_json === 'string' ? JSON.parse(r.content_json) : r.content_json;
      } catch (e) {
        logger.warn(`Failed to parse JSON content for component ${r.component_key}:`, e.message);
      }

      if (r.component_key === 'featured-videos' && parsed && typeof parsed === 'object') {
        try {
          const mainVidId = parsed.mainVideoId ? Number(parsed.mainVideoId) : (parsed.mainVideo?.id ? Number(parsed.mainVideo.id) : null);
          const subVidIds = Array.isArray(parsed.subVideoIds) && parsed.subVideoIds.length > 0
            ? parsed.subVideoIds.map(Number).filter(Boolean)
            : (Array.isArray(parsed.subVideos) ? parsed.subVideos.map((v) => Number(v?.id)).filter(Boolean) : []);
          const ids = Array.from(new Set([
            ...(mainVidId ? [mainVidId] : []),
            ...subVidIds,
          ].filter(Boolean)));

          if (ids.length > 0) {
            const placeholders = ids.map(() => '?').join(',');
            const [vidRows] = await pool.query(
              `SELECT id, title, subtitle, category, sub_category, year, duration, description, thumbnail_img, video_url, view, status
               FROM tb_web_videos
               WHERE id IN (${placeholders})
                 AND LOWER(TRIM(COALESCE(status, ''))) = 'live'
                 AND (view IS NULL OR LOWER(TRIM(view)) != 'hide')`,
              ids
            );
            const map = new Map(vidRows.map((v) => {
              const resolvedThumb = v.thumbnail_img || extractYouTubeThumbUrl(v.video_url) || '';
              return [Number(v.id), {
                id: v.id,
                title: v.title,
                subtitle: v.subtitle || v.description || '',
                description: v.description || '',
                category: v.category || 'products',
                sub_category: v.sub_category || '',
                tag: String(v.category || 'FEATURED').toUpperCase(),
                year: v.year || String(new Date().getFullYear()),
                duration: v.duration || '',
                thumbnail: resolvedThumb,
                thumbnail_img: resolvedThumb,
                videoUrl: v.video_url || '',
                video_url: v.video_url || '',
              }];
            }));

            if (mainVidId && map.has(mainVidId)) {
              const mv = map.get(mainVidId);
              parsed.mainVideoId = mainVidId;
              parsed.mainVideo = {
                ...mv,
                tag: parsed.mainVideo?.tag || mv.tag,
                subtitle: parsed.mainVideo?.subtitle || mv.subtitle,
              };
            } else {
              parsed.mainVideoId = null;
              parsed.mainVideo = null;
            }
            const nextSubVideos = subVidIds
              .map((sid) => map.get(Number(sid)) || null)
              .filter(Boolean);
            parsed.subVideos = nextSubVideos;
            parsed.subVideoIds = nextSubVideos.map((v) => Number(v.id)).filter(Boolean);
          }
        } catch (e) {
          logger.warn('Could not hydrate featured-videos:', e.message);
        }
      }

      if (
        (r.component_key === 'featured-products' ||
          r.component_key === 'featured_products' ||
          r.component_key === 'new-arrivals' ||
          r.component_key === 'new_arrivals') &&
        parsed &&
        typeof parsed === 'object'
      ) {
        try {
          const itemFallbackIds = Array.isArray(parsed.items)
            ? parsed.items.map((it) => Number(it?.id)).filter(Boolean)
            : [];
          const selectedProdIds = Array.isArray(parsed.selectedProductIds) && parsed.selectedProductIds.length > 0
            ? parsed.selectedProductIds.map(Number).filter(Boolean)
            : (Array.isArray(parsed.productIds) && parsed.productIds.length > 0
              ? parsed.productIds.map(Number).filter(Boolean)
              : itemFallbackIds);

          if (selectedProdIds.length > 0) {
            const placeholders = selectedProdIds.map(() => '?').join(',');
            const [[prodRows], variantRows, colorMap] = await Promise.all([
              pool.query(
                `SELECT p.id, p.pdt_code, p.url_slug, p.product, p.primary_img,
                        COALESCE(NULLIF(TRIM(p.default_colour), ''), NULLIF(TRIM(info.default_colour), '')) as default_colour,
                        info.\`desc\` as description, info.pdt_imgs,
                        (SELECT v.primary_img FROM tb_pdt_variants v WHERE v.pdt_id = p.id AND v.primary_img IS NOT NULL AND TRIM(v.primary_img) != '' AND (v.status IS NULL OR TRIM(v.status) = '' OR LOWER(TRIM(v.status)) IN ('live', 'active', '1')) ORDER BY v.sort_order ASC, v.id ASC LIMIT 1) as variant_img
                 FROM tb_pdt_products p
                 LEFT JOIN tb_pdt_categories cat ON p.parent_id = cat.id
                 LEFT JOIN tb_pdt_categories pcat ON cat.parent_id = pcat.id
                 LEFT JOIN tb_pdt_categories gpcat ON pcat.parent_id = gpcat.id
                 LEFT JOIN tb_pdt_product_info info ON p.id = info.pdt_id
                 WHERE p.id IN (${placeholders})
                   AND LOWER(TRIM(p.status)) = 'live'
                   AND (cat.id IS NULL OR LOWER(TRIM(cat.status)) = 'live')
                   AND (pcat.id IS NULL OR LOWER(TRIM(pcat.status)) = 'live')
                   AND (gpcat.id IS NULL OR LOWER(TRIM(gpcat.status)) = 'live')`,
                selectedProdIds
              ),
              catalogQueries.getVariantsByProductIds(selectedProdIds),
              catalogQueries.getCommonsColorMap(cleanOrg),
            ]);
            const variantsByPdtId = new Map();
            for (const v of variantRows || []) {
              const pid = Number(v.pdt_id);
              const meta = colorMap[String(v.colour || v.name || '').trim().toLowerCase()] || {};
              let parsedImgs = [];
              if (Array.isArray(v.imgs)) parsedImgs = v.imgs.filter(Boolean);
              else if (typeof v.imgs === 'string' && v.imgs.trim()) {
                try {
                  const arr = JSON.parse(v.imgs);
                  if (Array.isArray(arr)) parsedImgs = arr.filter(Boolean);
                } catch { /* ignore */ }
              }
              if (!variantsByPdtId.has(pid)) variantsByPdtId.set(pid, []);
              variantsByPdtId.get(pid).push({
                id: v.id,
                code: v.code || '',
                name: v.name || '',
                colour: v.colour || '',
                color: v.colour || v.name || '',
                hexCode: v.hex_code || v.hexCode || meta.hexCode || '',
                colorImage: meta.colorImage || '',
                image: v.image || '',
                imgs: parsedImgs,
              });
            }
            const extractFirstImg = (val) => {
              if (!val) return '';
              if (Array.isArray(val)) return String(val.find(Boolean) || '').trim();
              if (typeof val === 'string' && val.trim()) {
                const s = val.trim();
                if (s.startsWith('[')) {
                  try {
                    const arr = JSON.parse(s);
                    if (Array.isArray(arr) && arr[0]) return String(arr[0]).trim();
                  } catch { /* ignore */ }
                }
                return s;
              }
              return '';
            };
            const pMap = new Map(prodRows.map((p) => [Number(p.id), p]));
            const hydratedProducts = selectedProdIds
              .map((pid) => {
                const found = pMap.get(pid);
                if (found) {
                  const pVariants = variantsByPdtId.get(Number(found.id)) || [];
                  const defColKey = String(found.default_colour || '').trim().toLowerCase();
                  const defVar = defColKey
                    ? pVariants.find((v) =>
                        [v.colour, v.color, v.name].some((val) => String(val || '').trim().toLowerCase() === defColKey)
                      )
                    : pVariants[0];
                  // Alignment order: 1. Variant default -> 2. Product default -> 3. Common images -> 4. Variant additional
                  const varDefaultImg = defVar?.image || pVariants.find((v) => v.image)?.image || found.variant_img || '';
                  const prodDefaultImg = extractFirstImg(found.primary_img);
                  const prodCommonImg = extractFirstImg(found.pdt_imgs);
                  const varExtraImg = extractFirstImg(defVar?.imgs) || extractFirstImg(pVariants.find((v) => Array.isArray(v.imgs) && v.imgs.length > 0)?.imgs);
                  const imgVal = varDefaultImg || prodDefaultImg || prodCommonImg || varExtraImg || '';
                  return {
                    id: found.id,
                    pdt_code: found.pdt_code || '',
                    code: found.pdt_code || '',
                    urlSlug: found.url_slug || '',
                    defaultColour: found.default_colour || defVar?.colour || defVar?.color || '',
                    product: found.product || `Product #${found.id}`,
                    title: found.product || `Product #${found.id}`,
                    desc: found.description || '',
                    description: found.description || '',
                    primary_img: imgVal,
                    image: imgVal,
                    variants: pVariants,
                    linkUrl: found.pdt_code ? `/product-detail?code=${encodeURIComponent(found.pdt_code)}` : (found.url_slug ? `/product/${encodeURIComponent(found.url_slug)}` : '/products'),
                  };
                }
                return null;
              })
              .filter(Boolean);

            parsed.items = hydratedProducts;
            if (Array.isArray(parsed.selectedProductIds)) {
              parsed.selectedProductIds = hydratedProducts.map((it) => Number(it.id)).filter(Boolean);
            }
            if (Array.isArray(parsed.productIds)) {
              parsed.productIds = hydratedProducts.map((it) => Number(it.id)).filter(Boolean);
            }
          }
        } catch (e) {
          logger.warn('Could not hydrate featured-products / new-arrivals:', e.message);
        }
      }

      if (r.component_key === 'blogs-page-hero' && parsed && typeof parsed === 'object') {
        try {
          const featBlogKey = parsed.featuredBlogId || parsed.featuredBlog?.id || null;
          if (featBlogKey) {
            const detailRes = await catalogService.getBlogDetail(featBlogKey, cleanOrg);
            if (detailRes?.blog) {
              parsed.featuredBlog = detailRes.blog;
              parsed.featuredBlogId = detailRes.blog.id;
            } else {
              parsed.featuredBlog = null;
              parsed.featuredBlogId = null;
            }
          }
          const trendingIds = Array.isArray(parsed.trendingBlogIds)
            ? parsed.trendingBlogIds.map(Number).filter(Boolean)
            : (Array.isArray(parsed.trendingItems) ? parsed.trendingItems.map((it) => Number(it.id)).filter(Boolean) : []);
          if (trendingIds.length > 0) {
            const hydratedTrending = [];
            for (const tid of trendingIds) {
              const tRes = await catalogService.getBlogDetail(tid, cleanOrg);
              if (tRes?.blog) {
                hydratedTrending.push(tRes.blog);
              }
            }
            parsed.trendingItems = hydratedTrending;
            parsed.trendingBlogIds = hydratedTrending.map((b) => Number(b.id)).filter(Boolean);
          }
        } catch (e) {
          logger.warn('Could not hydrate blogs-page-hero:', e.message);
        }
      }

      if (
        (r.component_key === 'awards-and-achievements' ||
          r.component_key === 'exhibitions-and-events' ||
          r.component_key === 'landmark-projects' ||
          r.component_key === 'landmark_projects') &&
        parsed &&
        typeof parsed === 'object'
      ) {
        const formatHydratedBlog = (b) => ({
          id: b.id,
          title: b.title,
          author: b.authorName,
          written_by: b.authorName,
          location: b.location || '',
          category: b.category,
          subCategory: b.subCategory,
          image: r.component_key.includes('landmark')
            ? (b.mainImage || b.eventThumbnail || b.awardCertificateImage)
            : (b.eventThumbnail || b.awardCertificateImage || b.mainImage),
          mainImage: b.mainImage,
          primary_image: b.mainImage,
          awardCertificateImage: b.awardCertificateImage || '',
          eventThumbnail: b.eventThumbnail || '',
          gallery: Array.isArray(b.gallery) ? b.gallery : [],
          introduction: b.introduction || '',
          description: b.description || b.introduction || '',
          desc: b.description || b.introduction || '',
          dateMonthYear: b.dateMonthYear || '',
          readingTime: b.readingTime || '',
          link: `/blog-detail?id=${b.id}${b.urlSlug ? `&slug=${encodeURIComponent(b.urlSlug)}` : ''}`,
        });

        try {
          const featBlogKey = parsed.featuredBlogId || parsed.featuredBlog?.id || null;
          if (featBlogKey) {
            const featRes = await catalogService.getBlogDetail(Number(featBlogKey), cleanOrg);
            if (featRes?.blog) {
              parsed.featuredBlog = formatHydratedBlog(featRes.blog);
              parsed.featuredBlogId = featRes.blog.id;
            } else {
              parsed.featuredBlog = null;
              parsed.featuredBlogId = null;
            }
          }

          const selectedIds = Array.isArray(parsed.selectedBlogIds)
            ? parsed.selectedBlogIds.map(Number).filter(Boolean)
            : (Array.isArray(parsed.blogIds)
              ? parsed.blogIds.map(Number).filter(Boolean)
              : (Array.isArray(parsed.items) ? parsed.items.map((it) => Number(it?.id)).filter(Boolean) : []));
          if (selectedIds.length > 0) {
            const hydrated = [];
            for (const bid of selectedIds) {
              const detailRes = await catalogService.getBlogDetail(bid, cleanOrg);
              if (detailRes?.blog) {
                hydrated.push(formatHydratedBlog(detailRes.blog));
              }
            }
            parsed.items = hydrated;
            const liveIds = hydrated.map((b) => Number(b.id)).filter(Boolean);
            if (Array.isArray(parsed.selectedBlogIds)) parsed.selectedBlogIds = liveIds;
            if (Array.isArray(parsed.blogIds)) parsed.blogIds = liveIds;
          }
        } catch (e) {
          logger.warn(`Could not hydrate ${r.component_key}:`, e.message);
        }
      }

      components[r.component_key] = {
        componentId: r.component_key,
        componentKey: r.component_key,
        componentName: r.component_label,
        layoutId: r.layout_id,
        layoutName: r.layout_label,
        configuration: parsed,
        contentVersion: r.content_version,
        updatedAt: r.updated_at,
      };
    }

    return {
      success: true,
      page: {
        id: pageRouteId,
        slug: pageSlug,
      },
      components,
    };
  }
}

module.exports = new UiLayoutService();
