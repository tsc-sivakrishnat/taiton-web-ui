const catalogQueries = require('../queries/catalog.queries');
const config = require('../../config');
const logger = require('../../utils/logger');

function safeJsonParse(val, fallback = null) {
  if (!val) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

function normalizeFeaturesList(raw) {
  const parsed = safeJsonParse(raw, []);
  if (Array.isArray(parsed)) {
    return parsed
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const k = String(item.key || item.label || '').trim();
          const v = String(item.value || '').trim();
          if (k && v) return `${k}: ${v}`;
          return k || v || '';
        }
        return '';
      })
      .filter(Boolean);
  }
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.data)) {
      return parsed.data
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          if (item && typeof item === 'object') {
            const k = String(item.key || item.label || '').trim();
            const v = String(item.value || '').trim();
            if (k && v) return `${k}: ${v}`;
            return k || v || '';
          }
          return '';
        })
        .filter(Boolean);
    }
    if (parsed.type === 'table' && parsed.data && Array.isArray(parsed.data.rows)) {
      const headers = Array.isArray(parsed.data.headers) ? parsed.data.headers : [];
      return parsed.data.rows
        .map((row) => {
          if (!Array.isArray(row)) return '';
          return row
            .map((cell, idx) => {
              const val = String(cell ?? '').trim();
              if (!val) return '';
              return headers[idx] ? `${String(headers[idx]).trim()}: ${val}` : val;
            })
            .filter(Boolean)
            .join(' | ');
        })
        .filter(Boolean);
    }
  }
  return [];
}

function normalizeSpecsList(raw) {
  const parsed = safeJsonParse(raw, []);
  const toRow = (item) => {
    if (typeof item === 'string') {
      const s = item.trim();
      if (!s) return null;
      const colonIdx = s.indexOf(':');
      if (colonIdx > 0 && colonIdx < s.length - 1) {
        return { label: `${s.slice(0, colonIdx).trim()}:`, value: s.slice(colonIdx + 1).trim() };
      }
      return { label: 'Specification:', value: s };
    }
    if (item && typeof item === 'object') {
      const k = String(item.key || item.label || '').trim();
      const v = String(item.value || '').trim();
      if (!k && !v) return null;
      if (!v) return null;
      return { label: k ? `${k.replace(/:$/, '')}:` : 'Specification:', value: v };
    }
    return null;
  };

  if (Array.isArray(parsed)) {
    return parsed.map(toRow).filter(Boolean);
  }
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.data)) {
      return parsed.data.map(toRow).filter(Boolean);
    }
    if (parsed.type === 'table' && parsed.data && Array.isArray(parsed.data.rows)) {
      const headers = Array.isArray(parsed.data.headers) ? parsed.data.headers : [];
      return parsed.data.rows
        .map((row) => {
          if (!Array.isArray(row)) return null;
          const label = String(row[0] ?? headers[0] ?? '').trim();
          const rest = row.slice(1).map((c) => String(c ?? '').trim()).filter(Boolean).join(' / ');
          if (!label || !rest) return null;
          return { label: `${label.replace(/:$/, '')}:`, value: rest };
        })
        .filter(Boolean);
    }
  }
  return [];
}

function normalizeApplicationsList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((x) => (typeof x === 'string' ? x.trim() : x)).filter(Boolean);
  }
  const parsed = safeJsonParse(raw, null);
  if (Array.isArray(parsed)) {
    return parsed.map((x) => (typeof x === 'string' ? x.trim() : x)).filter(Boolean);
  }
  if (parsed && Array.isArray(parsed.data)) {
    return parsed.data.map((x) => (typeof x === 'string' ? x.trim() : x)).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function formatPriceString(rawPrice) {
  if (rawPrice === null || rawPrice === undefined || rawPrice === '') return '';
  const cleaned = String(rawPrice).replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return '';
  const num = Number(cleaned);
  if (!Number.isNaN(num) && num <= 0) return '';
  return String(rawPrice).startsWith('₹') ? String(rawPrice) : `₹${rawPrice}`;
}

function normalizeKitsList(raw) {
  const parsed = safeJsonParse(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((k, idx) => {
      if (typeof k === 'string') {
        return { kitId: `kit-${idx + 1}`, kitName: k.trim(), kitDisplay: '' };
      }
      if (k && typeof k === 'object') {
        return {
          kitId: k.kitId || k.id || `kit-${idx + 1}`,
          kitName: k.kitName || k.name || k.title || '',
          kitDisplay: k.kitDisplay || k.image_url || k.image || '',
          description: k.description || '',
        };
      }
      return null;
    })
    .filter((k) => k && k.kitName);
}

function normalizeFeaturesDetailed(raw) {
  const parsed = safeJsonParse(raw, null);
  const features = normalizeFeaturesList(raw);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const t = String(parsed.type || '').toLowerCase();
    if (t === 'table' && parsed.data) {
      const headers = Array.isArray(parsed.data.headers) ? parsed.data.headers : [];
      const rowHeaders = Array.isArray(parsed.data.rowHeaders) ? parsed.data.rowHeaders : [];
      const rows = Array.isArray(parsed.data.rows) ? parsed.data.rows : [];
      const rowHeaderLabel = String(parsed.data.rowHeaderLabel || parsed.rowHeaderLabel || '').trim();
      const hasRowHdrs = Boolean(rowHeaderLabel) || rowHeaders.some((r) => String(r || '').trim());
      const hasColHdrs = headers.some((h) => String(h || '').trim());
      const rawPos = parsed.headerPos || 'top';
      const resolvedPos =
        rawPos === 'left' || rawPos === 'both'
          ? rawPos
          : (hasRowHdrs ? (hasColHdrs ? 'both' : 'left') : 'top');
      return {
        features,
        featureType: 'table',
        featureHeaderPos: resolvedPos,
        featuresData: { headers, rowHeaders, rowHeaderLabel, rows },
      };
    }
    if (t === 'key_values' && Array.isArray(parsed.data)) {
      return {
        features,
        featureType: 'key_values',
        featureHeaderPos: 'top',
        featuresData: parsed.data,
      };
    }
  }
  return {
    features,
    featureType: 'points',
    featureHeaderPos: 'top',
    featuresData: features,
  };
}

function normalizeSpecsDetailed(raw) {
  const parsed = safeJsonParse(raw, []);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const rawType = String(parsed.type || '').toLowerCase();
    if (rawType === 'points' && Array.isArray(parsed.data)) {
      const points = parsed.data
        .map((item) => (typeof item === 'string' ? item.trim() : String(item?.value || item?.label || item?.key || '').trim()))
        .filter(Boolean);
      return {
        specType: 'points',
        specs: points,
        specsData: points,
      };
    }
    if (rawType === 'table' && parsed.data && Array.isArray(parsed.data.rows)) {
      const headers = Array.isArray(parsed.data.headers) ? parsed.data.headers : [];
      const rowHeaders = Array.isArray(parsed.data.rowHeaders) ? parsed.data.rowHeaders : [];
      const rowHeaderLabel = String(parsed.data.rowHeaderLabel || parsed.rowHeaderLabel || '').trim();
      const hasRowHdrs = Boolean(rowHeaderLabel) || rowHeaders.some((r) => String(r || '').trim());
      const hasColHdrs = headers.some((h) => String(h || '').trim());
      const rawPos = parsed.headerPos || 'top';
      const resolvedPos =
        rawPos === 'left' || rawPos === 'both'
          ? rawPos
          : (hasRowHdrs ? (hasColHdrs ? 'both' : 'left') : 'top');
      return {
        specType: 'table',
        specs: normalizeSpecsList(parsed),
        specsData: { ...parsed.data, rowHeaderLabel },
        specHeaderPos: resolvedPos,
      };
    }
    if (Array.isArray(parsed.data)) {
      const kv = normalizeSpecsList(parsed);
      return {
        specType: 'key_values',
        specs: kv,
        specsData: kv,
      };
    }
  }
  const kv = normalizeSpecsList(parsed);
  return {
    specType: 'key_values',
    specs: kv,
    specsData: kv,
  };
}

function normalizeAddlSectionDetailed(raw) {
  const parsed = safeJsonParse(raw, null);
  const usp = normalizeFeaturesList(raw);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const addlTitle = String(parsed.title || '').trim() || 'USP';
    const rawType = String(parsed.type || 'points').toLowerCase();
    if (rawType === 'table' && parsed.data) {
      const headers = Array.isArray(parsed.data.headers) ? parsed.data.headers : [];
      const rowHeaders = Array.isArray(parsed.data.rowHeaders) ? parsed.data.rowHeaders : [];
      const rows = Array.isArray(parsed.data.rows) ? parsed.data.rows : [];
      const rowHeaderLabel = String(parsed.data.rowHeaderLabel || parsed.rowHeaderLabel || '').trim();
      const hasRowHdrs = Boolean(rowHeaderLabel) || rowHeaders.some((r) => String(r || '').trim());
      const hasColHdrs = headers.some((h) => String(h || '').trim());
      const rawPos = parsed.headerPos || 'top';
      const resolvedPos =
        rawPos === 'left' || rawPos === 'both'
          ? rawPos
          : (hasRowHdrs ? (hasColHdrs ? 'both' : 'left') : 'top');
      return {
        addlTitle,
        addlType: 'table',
        addlHeaderPos: resolvedPos,
        addlData: { headers, rowHeaders, rowHeaderLabel, rows },
        usp,
      };
    }
    if (rawType === 'key_values' && Array.isArray(parsed.data)) {
      return {
        addlTitle,
        addlType: 'key_values',
        addlHeaderPos: 'top',
        addlData: parsed.data,
        usp,
      };
    }
    if (Array.isArray(parsed.data)) {
      const points = parsed.data
        .map((item) => (typeof item === 'string' ? item.trim() : String(item?.value || item?.label || item?.key || '').trim()))
        .filter(Boolean);
      return {
        addlTitle,
        addlType: 'points',
        addlHeaderPos: 'top',
        addlData: points,
        usp,
      };
    }
  }
  return {
    addlTitle: 'USP',
    addlType: 'points',
    addlHeaderPos: 'top',
    addlData: usp,
    usp,
  };
}

function extractFirstImgUrl(val) {
  if (!val) return '';
  if (Array.isArray(val)) {
    const found = val.find((x) => typeof x === 'string' && x.trim() && x.trim() !== '[]');
    return found ? found.trim() : '';
  }
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s || s === '[]' || s === 'null' || s === 'undefined') return '';
    if (s.startsWith('[') || s.startsWith('"')) {
      try {
        return extractFirstImgUrl(JSON.parse(s));
      } catch {
        return s;
      }
    }
    return s;
  }
  return '';
}

function resolveAlignedProductImage({ variant, productImage, commonImages = [], fallbackVariants = [] } = {}) {
  // 1. Variant default image or variant additional images (if variant image exists, do not fall back to product main image)
  const varDefaultImg = extractFirstImgUrl(variant?.image) || extractFirstImgUrl(fallbackVariants.find((v) => extractFirstImgUrl(v?.image))?.image);
  if (varDefaultImg) return varDefaultImg;
  const varExtraImg = extractFirstImgUrl(variant?.imgs) || extractFirstImgUrl(fallbackVariants.find((v) => extractFirstImgUrl(v?.imgs))?.imgs);
  if (varExtraImg) return varExtraImg;
  // 2. Product default image
  const prodDefaultImg = extractFirstImgUrl(productImage);
  if (prodDefaultImg) return prodDefaultImg;
  // 3. Common images (in product)
  return extractFirstImgUrl(commonImages) || '';
}

function resolveProductColorsFromCommons(p, colorMap = {}) {
  const byId = colorMap.byId || {};
  const hasCommonsRegistry = Object.keys(byId).length > 0;
  const rawIds = safeJsonParse(p.colour_ids, []);
  const colourIds = Array.isArray(rawIds) ? rawIds.map(Number).filter((n) => !isNaN(n) && n > 0) : [];
  const rawNames = safeJsonParse(p.product_colours || p.colours, []);
  const fallbackNames = Array.isArray(rawNames) ? rawNames.map((n) => String(n || '').trim()).filter(Boolean) : [];

  const colorSwatches = [];
  const resolvedNames = [];
  const seen = new Set();

  if (colourIds.length > 0 && hasCommonsRegistry) {
    for (const cid of colourIds) {
      const meta = byId[cid];
      if (meta && meta.name && !seen.has(meta.name.toLowerCase())) {
        seen.add(meta.name.toLowerCase());
        resolvedNames.push(meta.name);
        colorSwatches.push({
          id: meta.id,
          name: meta.name,
          hexCode: meta.hexCode || '',
          imageUrl: meta.colorImage || '',
        });
      }
    }
  } else {
    for (const cname of fallbackNames) {
      const meta = colorMap[cname.toLowerCase()] || {};
      const finalName = meta.name || cname;
      if (!seen.has(finalName.toLowerCase())) {
        seen.add(finalName.toLowerCase());
        resolvedNames.push(finalName);
        colorSwatches.push({
          id: meta.id || null,
          name: finalName,
          hexCode: meta.hexCode || '',
          imageUrl: meta.colorImage || '',
        });
      }
    }
  }

  let defaultColour = p.product_default_colour || p.default_colour || '';
  let defId = p.default_colour_id ? Number(p.default_colour_id) : null;
  if (defId && byId[defId]?.name) {
    defaultColour = byId[defId].name;
  } else if (defaultColour && colorMap[String(defaultColour).trim().toLowerCase()]?.name) {
    defaultColour = colorMap[String(defaultColour).trim().toLowerCase()].name;
  }
  if (resolvedNames.length > 0) {
    const stillAssigned = defaultColour && resolvedNames.some((n) => n.toLowerCase() === String(defaultColour).trim().toLowerCase());
    if (!stillAssigned) {
      defaultColour = resolvedNames[0];
      defId = colorSwatches[0]?.id || null;
    }
  }

  return {
    colourIds,
    colours: resolvedNames,
    defaultColourId: defId,
    defaultColour,
    colorSwatches,
  };
}

function filterVariantsByAssignedColors(variants = [], resolvedColor = {}) {
  const assignedNames = Array.isArray(resolvedColor?.colours) ? resolvedColor.colours : [];
  if (!Array.isArray(variants) || variants.length === 0 || assignedNames.length === 0) {
    return Array.isArray(variants) ? variants : [];
  }
  const allowedSet = new Set(assignedNames.map((n) => String(n || '').trim().toLowerCase()).filter(Boolean));
  return variants.filter((v) => {
    const colKey = String(v?.colour || v?.color || '').trim().toLowerCase();
    return colKey && allowedSet.has(colKey);
  });
}

function formatProductVariants(dbVariants = [], infoVariants = [], colorMap = {}, resolvedColor = {}) {
  const lookupColor = (label) => colorMap[String(label || '').trim().toLowerCase()] || {};
  const fallbackColor = resolvedColor?.defaultColour
    || (Array.isArray(resolvedColor?.colours) && resolvedColor.colours.length === 1 ? resolvedColor.colours[0] : '')
    || '';
  if (Array.isArray(dbVariants) && dbVariants.length > 0) {
    return dbVariants.map((v) => {
      const parsedImgs = safeJsonParse(v.imgs, []);
      const imgs = Array.isArray(parsedImgs)
        ? parsedImgs.filter((x) => typeof x === 'string' && x.trim())
        : (typeof v.imgs === 'string' && v.imgs.trim() ? [v.imgs.trim()] : []);
      const rawColour = String(v.colour || '').trim() || fallbackColor;
      const meta = lookupColor(rawColour);
      const resolvedName = meta.name || rawColour;
      return {
        id: v.id,
        code: v.code || '',
        name: v.name || '',
        colour: resolvedName,
        color: resolvedName || v.name || '',
        price: formatPriceString(v.price),
        sku: v.sku || '',
        image: v.image || '',
        imgs,
        hexCode: v.hex_code || v.hexCode || meta.hexCode || '',
        colorImage: meta.colorImage || '',
      };
    });
  }
  if (Array.isArray(infoVariants) && infoVariants.length > 0) {
    return infoVariants.map((v, i) => {
      const rawColour = String(v.colour || v.color || '').trim() || fallbackColor;
      const meta = lookupColor(rawColour);
      const resolvedName = meta.name || rawColour;
      return {
        id: i + 1,
        code: v.sku || '',
        name: v.name || v.variantName || resolvedName || '',
        colour: resolvedName,
        color: resolvedName || v.name || '',
        price: formatPriceString(v.price),
        sku: v.sku || '',
        image: v.image || v.variantDisplay || '',
        imgs: Array.isArray(v.imgs) ? v.imgs : [],
        hexCode: v.hexCode || v.hex_code || meta.hexCode || '',
        colorImage: meta.colorImage || '',
      };
    });
  }
  return [];
}

class CatalogService {
  async getCategories(orgCode = config.orgCode) {
    try {
      const [allRows, productRows] = await Promise.all([
        catalogQueries.getCategories(orgCode),
        catalogQueries.getProducts({ limit: 1000, offset: 0, orgCode }).catch(() => []),
      ]);

      if (!allRows || allRows.length === 0) {
        return { success: true, count: 0, categories: [] };
      }

      const productsByCatId = new Map();
      for (const p of productRows || []) {
        const key = Number(p.category_id || 0);
        if (!key) continue;
        if (!productsByCatId.has(key)) productsByCatId.set(key, []);
        const pCode = p.code || String(p.id);
        productsByCatId.get(key).push({
          id: p.id,
          code: pCode,
          name: p.name || '',
          urlSlug: p.url_slug || '',
          image: extractFirstImgUrl(p.image),
          url: `/product-detail?code=${encodeURIComponent(pCode)}`,
        });
      }

      const normType = (t) => String(t || '').trim().toLowerCase();
      let mainCats = allRows.filter((c) => normType(c.type) === 'cat' || normType(c.type) === 'category' || Number(c.parent_id) === 0);
      if (mainCats.length === 0) {
        mainCats = allRows.filter((c) => Number(c.parent_id) === 0);
      }

      const formatted = mainCats.map((cat) => {
        const subcategories = allRows
          .filter((sc) => (normType(sc.type) === 'sc' || normType(sc.type) === 'sub category' || normType(sc.type) === 'subcategory') && Number(sc.parent_id) === Number(cat.id))
          .map((sc) => {
            const items = allRows
              .filter((s2) => (normType(s2.type) === 's2c' || normType(s2.type) === 'sub sub category' || normType(s2.type) === 'subsubcategory') && Number(s2.parent_id) === Number(sc.id))
              .map((s2) => ({
                id: s2.id,
                name: s2.name || s2.title || s2.category || '',
                title: s2.title || s2.name || s2.category || '',
                description: s2.description || '',
                image: s2.image || s2.img || '',
                bannerImage: s2.banner_img || '',
                banner_img: s2.banner_img || '',
                catalogId: s2.catalog_id || null,
                urlSlug: s2.url_slug || '',
                url: `/product-list?catId=${s2.id}`,
                products: productsByCatId.get(Number(s2.id)) || [],
              }));

            const directSubProducts = productsByCatId.get(Number(sc.id)) || [];
            const nestedItemProducts = items.flatMap((it) => it.products || []);
            const seenSubProd = new Set();
            const subProducts = [...directSubProducts, ...nestedItemProducts].filter((pr) => {
              const k = String(pr.id || pr.code);
              if (seenSubProd.has(k)) return false;
              seenSubProd.add(k);
              return true;
            });

            return {
              id: sc.id,
              name: sc.name || sc.title || sc.category || '',
              title: sc.title || sc.name || sc.category || '',
              description: sc.description || '',
              image: sc.image || sc.img || '',
              bannerImage: sc.banner_img || '',
              banner_img: sc.banner_img || '',
              catalogId: sc.catalog_id || null,
              urlSlug: sc.url_slug || '',
              url: `/product-list?catId=${sc.id}`,
              items,
              directProducts: directSubProducts,
              products: subProducts,
            };
          });

        const directCatProducts = productsByCatId.get(Number(cat.id)) || [];
        const nestedCatProducts = subcategories.flatMap((sc) => sc.products || []);
        const seenCatProd = new Set();
        const catProducts = [...directCatProducts, ...nestedCatProducts].filter((pr) => {
          const k = String(pr.id || pr.code);
          if (seenCatProd.has(k)) return false;
          seenCatProd.add(k);
          return true;
        });

        return {
          id: cat.id,
          name: cat.name || cat.title || cat.category || '',
          title: cat.title || cat.name || cat.category || '',
          description: cat.description || '',
          image: cat.image || cat.img || '',
          bannerImage: cat.banner_img || '',
          banner_img: cat.banner_img || '',
          catalogId: cat.catalog_id || null,
          urlSlug: cat.url_slug || '',
          url: `/product-list?catId=${cat.id}`,
          subcategories,
          directProducts: directCatProducts,
          products: catProducts,
        };
      });

      return {
        success: true,
        count: formatted.length,
        categories: formatted,
      };
    } catch (e) {
      logger.error('CatalogService.getCategories error:', e.message);
      return { success: false, message: e.message, count: 0, categories: [] };
    }
  }

  async getSubcategories(catId = null, orgCode = config.orgCode) {
    try {
      const rows = await catalogQueries.getSubcategories(catId, orgCode);
      const subcategories = rows.map((r) => ({
        id: r.id,
        catId: r.cat_id,
        name: r.name || r.title || r.category || '',
        title: r.title || r.name || r.category || '',
        type: r.type,
        image: r.image || r.img || '',
        bannerImage: r.banner_img || '',
        banner_img: r.banner_img || '',
      }));
      return {
        success: true,
        count: subcategories.length,
        subcategories,
      };
    } catch (e) {
      logger.error('CatalogService.getSubcategories error:', e.message);
      return { success: false, message: e.message, subcategories: [] };
    }
  }

  async getProducts(params = {}) {
    try {
      const rows = await catalogQueries.getProducts(params);
      const [variantRows, colorMap] = await Promise.all([
        catalogQueries.getVariantsByProductIds(rows.map((p) => p.id)),
        catalogQueries.getCommonsColorMap(params.orgCode),
      ]);
      const variantsByPdtId = new Map();
      for (const v of variantRows) {
        const pid = Number(v.pdt_id);
        if (!variantsByPdtId.has(pid)) variantsByPdtId.set(pid, []);
        variantsByPdtId.get(pid).push(v);
      }

      const products = rows.map((p) => {
        const features = normalizeFeaturesList(p.features);
        const specs = normalizeSpecsList(p.specs);
        const infoVariants = safeJsonParse(p.info_variants, []);
        const kits = normalizeKitsList(p.kits);
        const resolvedColor = resolveProductColorsFromCommons(p, colorMap);
        const dbVariants = variantsByPdtId.get(Number(p.id)) || [];
        const formattedVariants = filterVariantsByAssignedColors(
          formatProductVariants(dbVariants, infoVariants, colorMap, resolvedColor),
          resolvedColor
        );
        const defaultColKey = String(resolvedColor.defaultColour || '').trim().toLowerCase();
        const defaultVariant = defaultColKey
          ? formattedVariants.find((v) =>
              [v.colour, v.color, v.name].some((val) => String(val || '').trim().toLowerCase() === defaultColKey)
            )
          : formattedVariants[0];
        const parsedPdtImgs = safeJsonParse(p.pdt_imgs, []);
        const commonImages = Array.isArray(parsedPdtImgs) ? parsedPdtImgs.filter(Boolean) : [];
        const defaultImage = extractFirstImgUrl(p.image);
        const resolvedImg = resolveAlignedProductImage({
          variant: defaultVariant,
          productImage: defaultImage,
          commonImages,
          fallbackVariants: formattedVariants,
        });
        return {
          id: p.id,
          code: p.code || String(p.id),
          urlSlug: p.url_slug || '',
          name: p.name || '',
          fullname: p.name || '',
          brand: p.brand || p.product_brand || '',
          defaultColour: resolvedColor.defaultColour,
          defaultColourId: resolvedColor.defaultColourId,
          colours: resolvedColor.colours,
          colourIds: resolvedColor.colourIds,
          colorSwatches: resolvedColor.colorSwatches,
          kits,
          categoryId: p.category_id,
          category: p.category_name || '',
          subcategory: p.subcategory_name || '',
          subSubcategory: p.sub_subcategory_name || '',
          defaultImage,
          commonImages,
          image: resolvedImg,
          images: Array.from(new Set([defaultImage, ...commonImages].filter(Boolean))),
          price: formatPriceString(p.price),
          description: p.description || '',
          features,
          specifications: specs,
          variants: formattedVariants,
          url: `/product-detail?code=${encodeURIComponent(p.code || p.id)}`,
        };
      });

      return {
        success: true,
        total: products.length,
        products,
      };
    } catch (e) {
      logger.error('CatalogService.getProducts error:', e.message);
      return { success: false, message: e.message, total: 0, products: [] };
    }
  }

  async getProductDetail(codeOrId, orgCode = config.orgCode) {
    try {
      const p = await catalogQueries.getProductByCodeOrId(codeOrId, orgCode);
      if (!p) {
        return { success: false, message: `Product not found for: ${codeOrId}`, product: null };
      }

      const [dbVariants, colorMap] = await Promise.all([
        catalogQueries.getProductVariants(p.id),
        catalogQueries.getCommonsColorMap(orgCode),
      ]);
      const featuresDetailed = normalizeFeaturesDetailed(p.features);
      const features = featuresDetailed.features;
      const specsDetailed = normalizeSpecsDetailed(p.specs);
      const specs = specsDetailed.specs;
      const additionalImages = safeJsonParse(p.pdt_imgs, []);
      const infoVariants = safeJsonParse(p.info_variants, []);
      const kits = normalizeKitsList(p.kits);
      const resolvedColor = resolveProductColorsFromCommons(p, colorMap);
      const addlFeatures = safeJsonParse(p.addl_features, null);
      const addlDetailed = normalizeAddlSectionDetailed(addlFeatures || p.addl_features);
      const uspList = addlDetailed.usp;

      const parsedPrimary = safeJsonParse(p.image, null);
      const defaultImage = extractFirstImgUrl(Array.isArray(parsedPrimary) ? parsedPrimary : p.image);
      const commonImages = Array.isArray(additionalImages)
        ? additionalImages.filter((u) => typeof u === 'string' && u.trim())
        : [];
      const images = Array.from(new Set([
        ...(Array.isArray(parsedPrimary) ? parsedPrimary : (defaultImage ? [defaultImage] : [])),
        ...commonImages,
      ].filter(Boolean)));

      const finalVariants = filterVariantsByAssignedColors(
        formatProductVariants(dbVariants, infoVariants, colorMap, resolvedColor),
        resolvedColor
      );
      const defaultColKey = String(resolvedColor.defaultColour || '').trim().toLowerCase();
      const defaultVar = defaultColKey
        ? finalVariants.find((v) =>
            [v.colour, v.color, v.name].some((val) => String(val || '').trim().toLowerCase() === defaultColKey)
          )
        : finalVariants[0];
      const resolvedPrimaryImg = resolveAlignedProductImage({
        variant: defaultVar,
        productImage: defaultImage,
        commonImages,
        fallbackVariants: finalVariants,
      });

      return {
        success: true,
        product: {
          id: p.id,
          code: p.code || '',
          urlSlug: p.url_slug || '',
          name: p.name || '',
          fullname: p.name || '',
          brand: p.brand || p.product_brand || '',
          defaultColour: resolvedColor.defaultColour,
          defaultColourId: resolvedColor.defaultColourId,
          colours: resolvedColor.colours,
          colourIds: resolvedColor.colourIds,
          colorSwatches: resolvedColor.colorSwatches,
          kits,
          categoryId: p.category_id,
          rootCategoryId: p.root_category_id || p.category_id,
          subcategoryId: p.subcategory_id || null,
          subSubcategoryId: p.sub_subcategory_id || null,
          catalogId: p.catalog_id || null,
          subId: p.sub_id || p.subcategory_id || null,
          category: p.category_name || '',
          subcategory: p.subcategory_name || '',
          subSubcategory: p.sub_subcategory_name || '',
          description: p.description || '',
          price: formatPriceString(p.price),
          defaultImage,
          commonImages,
          images,
          image: resolvedPrimaryImg,
          features,
          featureType: featuresDetailed.featureType,
          featuresData: featuresDetailed.featuresData,
          featureHeaderPos: featuresDetailed.featureHeaderPos || 'top',
          specifications: specs,
          specType: specsDetailed.specType,
          specsData: specsDetailed.specsData,
          specHeaderPos: specsDetailed.specHeaderPos || 'top',
          addlFeatures,
          addlTitle: addlDetailed.addlTitle,
          addlType: addlDetailed.addlType,
          addlHeaderPos: addlDetailed.addlHeaderPos,
          addlData: addlDetailed.addlData,
          acces: p.acces || '',
          relatedPdts: p.related_pdts || '',
          usp: uspList,
          applications: normalizeApplicationsList(p.applications),
          variants: finalVariants,
        },
      };
    } catch (e) {
      logger.error('CatalogService.getProductDetail error:', e.message);
      return { success: false, message: e.message, product: null };
    }
  }

  async getCatalogs(category = null, orgCode = config.orgCode) {
    try {
      const rows = await catalogQueries.getCatalogs(category, orgCode);
      const parsePageGroups = (raw) => {
        if (Array.isArray(raw)) return raw;
        if (typeof raw === 'string' && raw.trim()) {
          try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
          } catch (_) {
            return [];
          }
        }
        return [];
      };

      return {
        success: true,
        count: rows.length,
        catalogs: rows.map((r) => {
          const orientation = String(r.orientation || '').trim().toLowerCase() === 'landscape' ? 'landscape' : 'portrait';
          const parsedGroups = parsePageGroups(r.page_groups).filter(
            (g) => g && (g.image1 || g.image_1 || g.image2 || g.image_2)
          );
          const totalSpreadPages = parsedGroups.length > 0
            ? parsedGroups.length * (orientation === 'landscape' ? 1 : 2)
            : (r.image_1 || r.image_2 ? (orientation === 'landscape' ? 1 : 2) : 0);
          const pageLabel = (r.page_count && String(r.page_count).trim())
            ? String(r.page_count).trim()
            : (totalSpreadPages > 0 ? `${totalSpreadPages} Pages` : '');
          const editionLabel = (r.edition && String(r.edition).trim())
            ? String(r.edition).trim()
            : (r.publish_year ? String(r.publish_year) : '');
          const cleanCatFile = (u) => {
            const s = String(u || '').trim();
            return !s || s === '#' || s === '/' || s === 'null' || s === 'undefined' ? '' : s;
          };
          const cleanFile = cleanCatFile(r.downloadUrl || r.file_url);
          const cleanPricedFile = cleanCatFile(r.downloadUrlPriced || r.file_url_priced);
          return {
            id: r.id,
            title: r.title || '',
            name: r.title || '',
            category: r.category || '',
            orientation,
            image: r.image || '',
            thumbnail_img: r.image || '',
            downloadUrl: cleanFile,
            file_url: cleanFile,
            downloadUrlPriced: cleanPricedFile,
            file_url_priced: cleanPricedFile,
            publish_year: r.publish_year || '',
            edition: editionLabel,
            updated_badge: r.updated_badge || '',
            product_page_thumbnail: r.product_page_thumbnail || '',
            page_name: r.page_name || '',
            image_1: r.image_1 || '',
            image_2: r.image_2 || '',
            page_groups: parsedGroups,
            page_count: pageLabel,
            pages: pageLabel,
            pageCount: totalSpreadPages,
            synced_at: r.synced_at || null,
          };
        }),
      };
    } catch (e) {
      logger.error('CatalogService.getCatalogs error:', e.message);
      return { success: false, message: e.message, count: 0, catalogs: [] };
    }
  }

  async getSpaces(orgCode = config.orgCode) {
    try {
      const [rows, colorMap] = await Promise.all([
        catalogQueries.getSpaces(orgCode),
        catalogQueries.getCommonsColorMap(orgCode),
      ]);

      const spaceHotspotsList = await Promise.all(
        rows.map((sp) => catalogQueries.getSpaceHotspots(sp.id))
      );

      const allPdtIds = [];
      for (const hotspots of spaceHotspotsList) {
        for (const h of hotspots) {
          const pid = Number(h.resolved_pdt_id || h.product_id || 0);
          if (pid > 0) allPdtIds.push(pid);
        }
      }

      const variantRows = await catalogQueries.getVariantsByProductIds(allPdtIds);
      const variantsByPdtId = new Map();
      for (const v of variantRows) {
        const pid = Number(v.pdt_id);
        if (!variantsByPdtId.has(pid)) variantsByPdtId.set(pid, []);
        variantsByPdtId.get(pid).push(v);
      }

      const spaces = rows.map((sp, spIdx) => {
        const rawHotspots = spaceHotspotsList[spIdx] || [];
        const hotspots = rawHotspots.filter(
          (h, idx, arr) => !h.id || arr.findIndex((x) => x.id === h.id) === idx
        );
        const pts = hotspots.map((h) => {
          const specs = normalizeSpecsList(h.product_specs);
          const features = normalizeFeaturesList(h.product_features);
          const infoVariants = safeJsonParse(h.product_variants, []);
          const pdtId = Number(h.resolved_pdt_id || h.product_id || 0);
          const dbVariants = pdtId > 0 ? (variantsByPdtId.get(pdtId) || []) : [];
          const resolvedColor = resolveProductColorsFromCommons({
            colour_ids: h.colour_ids,
            colours: h.product_colours || h.info_colours,
            default_colour: h.product_default_colour || h.info_default_colour,
            default_colour_id: h.default_colour_id,
          }, colorMap);
          const formattedVariants = formatProductVariants(dbVariants, infoVariants, colorMap, resolvedColor);
          const defaultColKey = String(resolvedColor.defaultColour || '').trim().toLowerCase();
          const defaultVariant = defaultColKey
            ? formattedVariants.find((v) =>
                [v.colour, v.color, v.name].some((val) => String(val || '').trim().toLowerCase() === defaultColKey)
              )
            : formattedVariants[0];
          const parsedPdtImgs = safeJsonParse(h.product_common_imgs, []);
          const commonImages = Array.isArray(parsedPdtImgs)
            ? parsedPdtImgs.map((x) => extractFirstImgUrl(x)).filter(Boolean)
            : [];
          const defaultImage = extractFirstImgUrl(h.product_img);
          const resolvedImg = resolveAlignedProductImage({
            variant: defaultVariant,
            productImage: defaultImage,
            commonImages,
            fallbackVariants: formattedVariants,
          });
          const hasProductInfo = Boolean(h.product_name || h.c || h.label);
          return {
            id: h.id,
            c: h.c,
            x: Number(h.x) || 0,
            y: Number(h.y) || 0,
            label: h.label || h.product_name || h.c || '',
            product: hasProductInfo ? {
              c: h.c,
              name: h.product_name || h.label || h.c || '',
              label: h.label || h.product_name || h.c || '',
              defaultImage,
              commonImages,
              img: resolvedImg,
              images: Array.from(new Set([defaultImage, ...commonImages].filter(Boolean))),
              d: h.product_desc || '',
              description: h.product_desc || '',
              price: h.product_price ? `₹${h.product_price}` : '',
              features: Array.isArray(features) ? features : [],
              s: specs,
              specifications: specs,
              defaultColour: resolvedColor.defaultColour,
              colours: resolvedColor.colours,
              colourIds: resolvedColor.colourIds,
              colorSwatches: resolvedColor.colorSwatches,
              variants: formattedVariants,
            } : null,
          };
        });

        return {
          id: sp.id,
          name: sp.name || sp.title || '',
          title: sp.title || sp.name || '',
          description: sp.description || '',
          img: sp.img || sp.image || '',
          image: sp.img || sp.image || '',
          sort_order: sp.sort_order,
          pts,
          hotspots: pts,
        };
      });

      return {
        success: true,
        count: spaces.length,
        spaces,
      };
    } catch (e) {
      logger.error('CatalogService.getSpaces error:', e.message);
      return { success: false, message: e.message, count: 0, spaces: [] };
    }
  }

  async saveSpace(spaceData, orgCode = config.orgCode) {
    try {
      const spaceId = await catalogQueries.saveSpace(spaceData, orgCode);
      return { success: true, spaceId, message: 'Space saved successfully' };
    } catch (e) {
      logger.error('CatalogService.saveSpace error:', e.message);
      return { success: false, message: e.message };
    }
  }

  async deleteSpace(spaceId) {
    try {
      await catalogQueries.deleteSpace(spaceId);
      return { success: true, message: 'Space deleted successfully' };
    } catch (e) {
      logger.error('CatalogService.deleteSpace error:', e.message);
      return { success: false, message: e.message };
    }
  }

  async getVideos(orgCode = config.orgCode) {
    const extractYtThumb = (url) => {
      if (!url) return '';
      const m = String(url).trim().match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|youtube\.com\/embed\/|youtube\.com\/live\/)([A-Za-z0-9_-]{6,})/i);
      return m && m[1] ? `https://img.youtube.com/vi/${m[1]}/hqdefault.jpg` : '';
    };
    try {
      const rows = await catalogQueries.getVideos(orgCode);
      const videos = (rows || []).map((v) => {
        const resolvedThumb = v.thumbnail_img || extractYtThumb(v.video_url) || '';
        return {
          id: v.id,
          title: v.title || '',
          subtitle: v.subtitle || '',
          category: v.category || 'products',
          subCategory: v.sub_category || '',
          sub_category: v.sub_category || '',
          year: v.year || '',
          duration: v.duration || '',
          description: v.description || '',
          thumbnail: resolvedThumb,
          thumbnail_img: resolvedThumb,
          videoUrl: v.video_url || '',
          video_url: v.video_url || '',
          featuredType: v.featured_type || 'none',
          featured_type: v.featured_type || 'none',
          tag: v.featured_tag || String(v.category || 'VIDEOS').toUpperCase(),
        };
      });
      return { success: true, count: videos.length, videos };
    } catch (e) {
      logger.error('CatalogService.getVideos error:', e.message);
      return { success: true, count: 0, videos: [] };
    }
  }

  async getCareers(orgCode = config.orgCode) {
    const cleanHtmlLines = (text) =>
      String(text || '')
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\/\s*(?:div|p|li|h[1-6]|tr|blockquote)\s*>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .split(/\r?\n/)
        .map((s) => s.replace(/^[-•▶*]\s*/, '').trim())
        .filter(Boolean);

    const preserveInlineTags = (text) =>
      String(text || '')
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\/\s*(?:div|p|li|h[1-6]|tr|blockquote)\s*>/gi, '\n')
        .replace(/<(?!\/?(?:a|b|strong|i|em|u|s|span|mark)\b)[^>]+>/gi, '')
        .split(/\r?\n/)
        .map((s) => s.replace(/^[-•▶*]\s*/, '').trim())
        .filter(Boolean);

    const toList = (val, keepLinks = false) => {
      const parser = keepLinks ? preserveInlineTags : cleanHtmlLines;
      if (Array.isArray(val)) {
        return val.flatMap((x) => parser(x));
      }
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!trimmed) return [];
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) return parsed.flatMap((x) => parser(x));
          } catch (_) { /* fallback to HTML/line split */ }
        }
        return parser(trimmed);
      }
      return [];
    };

    try {
      const rows = await catalogQueries.getCareers(orgCode);
      const careers = (rows || []).map((c) => ({
        id: c.id,
        title: c.title || '',
        department: c.department || '',
        location: c.location || '',
        employmentType: c.employment_type || '',
        employment_type: c.employment_type || '',
        experience: c.experience || '',
        qualification: c.qualification || '',
        salaryRange: c.salary_range || '',
        salary_range: c.salary_range || '',
        description: c.description || '',
        requirements: c.requirements || '',
        jobDescriptions: toList(c.description, true),
        requiredSkills: toList(c.requirements, true),
        applyLink: c.apply_link || '',
        createdAt: c.created_at || null,
        postedAt: c.created_at || c.synced_at || null,
        syncedAt: c.synced_at || null,
      }));
      return { success: true, count: careers.length, careers };
    } catch (e) {
      logger.error('CatalogService.getCareers error:', e.message);
      return { success: false, message: e.message, count: 0, careers: [] };
    }
  }

  async getSiteSettings() {
    try {
      const raw = await catalogQueries.getSiteSettings();
      const valid = ['logged_in', 'hidden', 'all'];
      const priceVisibility = valid.includes(raw.price_visibility) ? raw.price_visibility : 'logged_in';
      return {
        success: true,
        settings: {
          priceVisibility,
        },
      };
    } catch (e) {
      logger.error('CatalogService.getSiteSettings error:', e.message);
      return { success: true, settings: { priceVisibility: 'logged_in' } };
    }
  }

  _formatBlogRow(b) {
    let parsed = {};
    if (b.post_content && typeof b.post_content === 'string' && b.post_content.trim().startsWith('{')) {
      try {
        parsed = JSON.parse(b.post_content);
      } catch (_) {}
    }

    const toArr = (v) => {
      if (Array.isArray(v)) return v.filter(Boolean);
      if (typeof v === 'string' && v.trim()) {
        if (v.trim().startsWith('[')) {
          try {
            const p = JSON.parse(v);
            if (Array.isArray(p)) return p.filter(Boolean);
          } catch (_) {}
        }
        return v.split(',').map((s) => s.trim()).filter(Boolean);
      }
      return [];
    };

    const rawDate = parsed.date_month_year || parsed.publish_date || b.created_at;
    let formattedDate = '';
    if (parsed.date_month_year) {
      formattedDate = String(parsed.date_month_year);
    } else if (rawDate) {
      const d = new Date(rawDate);
      if (!Number.isNaN(d.getTime())) {
        formattedDate = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      }
    }

    let formattedUpdatedDate = '';
    const rawUpdated = parsed.last_updated_date || parsed.updated_at || b.synced_at || b.updated_at || b.created_at;
    if (parsed.last_updated_date) {
      const d = new Date(parsed.last_updated_date);
      formattedUpdatedDate = Number.isNaN(d.getTime())
        ? String(parsed.last_updated_date)
        : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    } else if (rawUpdated) {
      const d = new Date(rawUpdated);
      if (!Number.isNaN(d.getTime())) {
        formattedUpdatedDate = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      }
    }

    const fallbackSlug = String(b.title || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)+/g, '');

    const category = parsed.blog_category || b.highlighter || 'Architectural Insights';
    const subCategory = parsed.sub_category || parsed.subCategory || '';
    const subSubCategory = parsed.sub_sub_category || parsed.subSubCategory || '';
    const mainImage = b.primary_image || parsed.featured_image || parsed.main_image || parsed.primary_image || '';
    const blogInfo = parsed.blog_content || parsed.blog_info || (!b.post_content?.trim().startsWith('{') ? b.post_content : '') || '';

    return {
      id: b.id,
      blogId: parsed.blog_id || `blog-${b.id}`,
      category,
      subCategory,
      sub_category: subCategory,
      subSubCategory,
      sub_sub_category: subSubCategory,
      location: parsed.location || parsed.project_location || b.location || '',
      title: b.title || '',
      urlSlug: parsed.url_slug || fallbackSlug,
      url_slug: parsed.url_slug || fallbackSlug,
      description: b.description || parsed.blog_description || parsed.description || '',
      blog_description: parsed.blog_description || b.description || '',
      authorName: parsed.author_name || b.written_by || 'TAITON Team',
      authorRole: parsed.author_role || '',
      authorBio: parsed.author_bio || '',
      authorImage: parsed.author_image || '',
      dateMonthYear: formattedDate,
      date: formattedDate,
      readingTime: parsed.reading_time || '5 min read',
      status: b.status || 'live',
      relatedTeam: toArr(parsed.related_team || parsed.relatedTeam),
      mainImage,
      image: mainImage,
      gallery: toArr(parsed.gallery),
      awardCertificateImage: parsed.award_certificate_image || '',
      eventThumbnail: parsed.event_thumbnail || '',
      introduction: parsed.introduction || '',
      productsUsed: toArr(parsed.products_used || parsed.productsUsed || parsed.related_products),
      finishesUsed: toArr(parsed.finishes_used || parsed.finishesUsed),
      applications: Array.isArray(parsed.applications) ? parsed.applications : toArr(parsed.applications),
      blogInfo,
      blog_content: blogInfo,
      quoteText: parsed.quote_text || '',
      faqs: Array.isArray(parsed.faq_section) ? parsed.faq_section : [],
      lastUpdatedDate: formattedUpdatedDate,
      imageAltText: parsed.image_alt_text || b.title || '',
    };
  }

  _filterInactiveProductsUsed(blog, inactiveMarkers) {
    if (!blog || !inactiveMarkers || inactiveMarkers.size === 0 || !Array.isArray(blog.productsUsed) || blog.productsUsed.length === 0) {
      return blog;
    }
    const filtered = blog.productsUsed.filter((entry) => {
      const raw = String(entry || '').trim();
      if (!raw) return false;
      const cleanCode = raw.replace(/\(.*\)/, '').trim().toLowerCase();
      return !inactiveMarkers.has(raw.toLowerCase()) && !inactiveMarkers.has(cleanCode);
    });
    return { ...blog, productsUsed: filtered };
  }

  async getBlogs(orgCode = config.orgCode, filters = {}) {
    try {
      const [rows, inactiveMarkers] = await Promise.all([
        catalogQueries.getBlogs(orgCode, filters),
        catalogQueries.getInactiveProductMarkers(orgCode).catch(() => new Set()),
      ]);
      const blogs = (rows || []).map((b) => this._filterInactiveProductsUsed(this._formatBlogRow(b), inactiveMarkers));
      return { success: true, count: blogs.length, blogs };
    } catch (e) {
      logger.error('CatalogService.getBlogs error:', e.message);
      return { success: false, message: e.message, count: 0, blogs: [] };
    }
  }

  async _enrichBlogProductsAndFinishes(blog, orgCode = config.orgCode) {
    if (!blog) return blog;
    const rawProds = Array.isArray(blog.productsUsed) ? blog.productsUsed : [];
    const rawFinishes = Array.isArray(blog.finishesUsed) ? blog.finishesUsed : [];
    if (rawProds.length === 0 && rawFinishes.length === 0) {
      return { ...blog, productsUsedDetails: [], finishesUsedDetails: [] };
    }

    const [productsRes, colorMap] = await Promise.all([
      rawProds.length > 0
        ? this.getProducts({ limit: 1000, offset: 0, orgCode }).catch(() => ({ products: [] }))
        : Promise.resolve({ products: [] }),
      rawFinishes.length > 0
        ? catalogQueries.getCommonsColorMap(orgCode).catch(() => ({ byId: {} }))
        : Promise.resolve({ byId: {} }),
    ]);

    const liveProducts = Array.isArray(productsRes?.products) ? productsRes.products : [];
    const byCode = new Map();
    const byName = new Map();
    const byId = new Map();
    const byVariantCode = new Map();

    for (const prod of liveProducts) {
      const codeKey = String(prod.code || '').trim().toLowerCase();
      const nameKey = String(prod.fullname || prod.name || '').trim().toLowerCase();
      const slugKey = String(prod.urlSlug || '').trim().toLowerCase();
      if (codeKey && !byCode.has(codeKey)) byCode.set(codeKey, prod);
      if (nameKey && !byName.has(nameKey)) byName.set(nameKey, prod);
      if (slugKey && !byName.has(slugKey)) byName.set(slugKey, prod);
      if (prod.id !== undefined && prod.id !== null) {
        byId.set(String(prod.id), prod);
        byId.set(`prd-${prod.id}`, prod);
      }
      if (Array.isArray(prod.variants)) {
        for (const v of prod.variants) {
          for (const vk of [v?.code, v?.sku]) {
            const cleanVk = String(vk || '').trim().toLowerCase();
            if (cleanVk && !byVariantCode.has(cleanVk)) {
              byVariantCode.set(cleanVk, { product: prod, variant: v });
            }
          }
        }
      }
    }

    const productsUsedDetails = rawProds
      .map((entry) => {
        const raw = String(entry || '').trim();
        if (!raw) return null;
        const lower = raw.toLowerCase();
        const stripped = raw.replace(/\([^)]*\)/g, '').trim().toLowerCase();
        const parenMatch = raw.match(/\(([^)]+)\)/);
        const parenVal = parenMatch ? String(parenMatch[1] || '').trim().toLowerCase() : '';

        let matchedProd =
          byCode.get(lower) ||
          byCode.get(stripped) ||
          (parenVal ? byCode.get(parenVal) : null) ||
          byId.get(lower) ||
          byName.get(lower) ||
          byName.get(stripped) ||
          null;

        let matchedVariant = null;
        if (!matchedProd) {
          const varHit =
            byVariantCode.get(lower) ||
            byVariantCode.get(stripped) ||
            (parenVal ? byVariantCode.get(parenVal) : null);
          if (varHit) {
            matchedProd = varHit.product;
            matchedVariant = varHit.variant;
          }
        }

        if (!matchedProd) {
          return {
            entry: raw,
            matched: false,
            id: null,
            code: raw,
            name: '',
            image: '',
            defaultImage: '',
            commonImages: [],
            defaultColour: '',
            colours: [],
            colorSwatches: [],
            variants: [],
            url: `/product-list?search=${encodeURIComponent(stripped || raw)}`,
          };
        }

        const matchedVarImg =
          matchedVariant?.image ||
          (Array.isArray(matchedVariant?.imgs) && matchedVariant.imgs[0]) ||
          '';

        return {
          entry: raw,
          matched: true,
          id: matchedProd.id,
          code: matchedProd.code,
          name: matchedProd.fullname || matchedProd.name || '',
          image: matchedVarImg || matchedProd.image || '',
          defaultImage: matchedProd.defaultImage || '',
          commonImages: Array.isArray(matchedProd.commonImages) ? matchedProd.commonImages : [],
          defaultColour: matchedVariant
            ? matchedVariant.colour || matchedVariant.color || matchedProd.defaultColour || ''
            : matchedProd.defaultColour || '',
          colours: Array.isArray(matchedProd.colours) ? matchedProd.colours : [],
          colorSwatches: Array.isArray(matchedProd.colorSwatches) ? matchedProd.colorSwatches : [],
          variants: Array.isArray(matchedProd.variants) ? matchedProd.variants : [],
          url: matchedProd.url || `/product-detail?code=${encodeURIComponent(matchedProd.code)}`,
        };
      })
      .filter(Boolean);

    const swatchFallbackMap = new Map();
    for (const item of productsUsedDetails) {
      for (const sw of item.colorSwatches || []) {
        const k = String(sw?.name || '').trim().toLowerCase();
        if (k && !swatchFallbackMap.has(k)) {
          swatchFallbackMap.set(k, {
            name: sw.name || '',
            hexCode: sw.hexCode || '',
            colorImage: sw.imageUrl || sw.colorImage || '',
          });
        }
      }
      for (const v of item.variants || []) {
        const k = String(v?.colour || v?.color || '').trim().toLowerCase();
        if (k && !swatchFallbackMap.has(k) && (v.hexCode || v.colorImage)) {
          swatchFallbackMap.set(k, {
            name: v.colour || v.color || '',
            hexCode: v.hexCode || '',
            colorImage: v.colorImage || '',
          });
        }
      }
    }

    const resolveFinishMeta = (label) => {
      const clean = String(label || '').trim();
      const lower = clean.toLowerCase();
      const stripped = clean.replace(/\([^)]*\)/g, '').trim().toLowerCase();
      const parenMatch = clean.match(/\(([^)]+)\)/);
      const parenToken = parenMatch ? String(parenMatch[1] || '').trim().toLowerCase() : '';

      const lookupCandidate = (key) => {
        if (!key) return null;
        return colorMap[key] || swatchFallbackMap.get(key) || null;
      };

      const directHit = lookupCandidate(lower) || lookupCandidate(stripped) || lookupCandidate(parenToken);
      if (directHit) return directHit;

      for (const [k, meta] of Object.entries(colorMap)) {
        if (k === 'byId' || !meta || typeof meta !== 'object') continue;
        if (stripped && (k === stripped || k.startsWith(`${stripped} `) || stripped.startsWith(`${k} `))) {
          return meta;
        }
      }
      return null;
    };

    const finishesUsedDetails = rawFinishes
      .map((fin) => {
        const label = String(fin || '').trim();
        if (!label) return null;
        const meta = resolveFinishMeta(label);
        return {
          name: label,
          matchedName: meta?.name || label,
          hexCode: meta?.hexCode || '',
          imageUrl: meta?.colorImage || meta?.imageUrl || '',
        };
      })
      .filter(Boolean);

    return {
      ...blog,
      productsUsedDetails,
      finishesUsedDetails,
    };
  }

  async getBlogDetail(idOrSlug, orgCode = config.orgCode) {
    try {
      const [row, inactiveMarkers] = await Promise.all([
        catalogQueries.getBlogByIdOrSlug(idOrSlug, orgCode),
        catalogQueries.getInactiveProductMarkers(orgCode).catch(() => new Set()),
      ]);
      if (!row) {
        return { success: false, message: 'Blog not found', blog: null };
      }
      const filtered = this._filterInactiveProductsUsed(this._formatBlogRow(row), inactiveMarkers);
      const enriched = await this._enrichBlogProductsAndFinishes(filtered, orgCode);
      return { success: true, blog: enriched };
    } catch (e) {
      logger.error('CatalogService.getBlogDetail error:', e.message);
      return { success: false, message: e.message, blog: null };
    }
  }

  async getWebNotifications(orgCode = config.orgCode) {
    try {
      const rows = await catalogQueries.getWebNotifications(orgCode);
      const notifications = (rows || []).map((n) => ({
        id: n.id,
        title: n.title || '',
        description: n.description || '',
        link: n.link || '',
        image_url: n.image_url || '',
        imageUrl: n.image_url || '',
        sort_order: Number(n.sort_order) || 0,
        created_at: n.created_at || null,
        updated_at: n.updated_at || null,
      }));
      return { success: true, count: notifications.length, notifications };
    } catch (e) {
      logger.error('CatalogService.getWebNotifications error:', e.message);
      return { success: false, message: e.message, count: 0, notifications: [] };
    }
  }
}

module.exports = new CatalogService();
