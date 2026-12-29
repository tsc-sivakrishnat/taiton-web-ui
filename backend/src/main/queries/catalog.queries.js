const { pool } = require('../../resources/connection');
const config = require('../../config');

function orgClause(column, orgCode = config.orgCode) {
  const clean = String(orgCode || 'taiton').trim().toLowerCase();
  if (!clean || clean === 'tait' || clean === 'taiton' || clean === 'org_taiton' || clean === 'techtrole') {
    return { clause: `LOWER(${column}) IN ('tait', 'taiton', 'org_taiton')`, params: [] };
  }
  return { clause: `LOWER(${column}) = LOWER(?)`, params: [clean] };
}

const catalogQueries = {
  /**
   * Get all live categories from tb_pdt_categories
   */
  async getCategories(orgCode = config.orgCode) {
    const org = orgClause('org_code', orgCode);
    const [rows] = await pool.query(
      `SELECT id, org_code, type, parent_id, category AS name, category AS title, category, description, img AS image, img, banner_img, catalog_id, url_slug, status, sort_order
       FROM tb_pdt_categories
       WHERE status = 'live' AND ${org.clause}
       ORDER BY sort_order ASC, id ASC`,
      org.params
    );
    return rows;
  },

  /**
   * Get subcategories from tb_pdt_categories, optionally filtered by catId
   */
  async getSubcategories(catId = null, orgCode = config.orgCode) {
    const org = orgClause('org_code', orgCode);
    if (catId && catId !== 'all' && catId !== 'All') {
      const isNum = !isNaN(Number(catId));
      let parentIds = [];
      if (isNum) {
        parentIds = [Number(catId)];
      } else {
        const cleanRaw = String(catId).trim().toLowerCase();
        const clean = cleanRaw.replace(/-/g, ' ');
        const [found] = await pool.query(
          `SELECT id FROM tb_pdt_categories WHERE status = 'live' AND ${org.clause} AND (LOWER(url_slug) = ? OR category LIKE ? OR id = ?)`,
          [...org.params, cleanRaw, `%${clean}%`, Number(catId) || 0]
        );
        parentIds = found.map((f) => f.id);
      }

      if (parentIds.length === 0) {
        return [];
      }

      // Return direct children or matching categories (only if ancestors are live)
      const [rows] = await pool.query(
        `SELECT sc.id, sc.parent_id AS cat_id, sc.type, sc.category AS name, sc.category AS title, sc.category, sc.img AS image, sc.img, sc.banner_img, sc.status, sc.sort_order
         FROM tb_pdt_categories sc
         LEFT JOIN tb_pdt_categories pc ON sc.parent_id = pc.id
         LEFT JOIN tb_pdt_categories gpc ON pc.parent_id = gpc.id
         WHERE sc.status = 'live' AND ${orgClause('sc.org_code', orgCode).clause}
           AND (sc.parent_id IN (?) OR sc.id IN (?))
           AND (pc.id IS NULL OR LOWER(TRIM(pc.status)) = 'live')
           AND (gpc.id IS NULL OR LOWER(TRIM(gpc.status)) = 'live')
         ORDER BY sc.sort_order ASC, sc.id ASC`,
        [...orgClause('sc.org_code', orgCode).params, parentIds, parentIds]
      );
      return rows;
    }

    // Return all subcategories and sub-subcategories (type = 'sc' or 's2c' or parent_id > 0) with live ancestors
    const [rows] = await pool.query(
      `SELECT sc.id, sc.parent_id AS cat_id, sc.type, sc.category AS name, sc.category AS title, sc.category, sc.img AS image, sc.img, sc.banner_img, sc.status, sc.sort_order
       FROM tb_pdt_categories sc
       LEFT JOIN tb_pdt_categories pc ON sc.parent_id = pc.id
       LEFT JOIN tb_pdt_categories gpc ON pc.parent_id = gpc.id
       WHERE sc.status = 'live' AND ${orgClause('sc.org_code', orgCode).clause}
         AND (sc.type IN ('sc', 's2c') OR sc.parent_id > 0)
         AND (pc.id IS NULL OR LOWER(TRIM(pc.status)) = 'live')
         AND (gpc.id IS NULL OR LOWER(TRIM(gpc.status)) = 'live')
       ORDER BY sc.sort_order ASC, sc.id ASC`,
      orgClause('sc.org_code', orgCode).params
    );
    return rows;
  },

  /**
   * Get all live products with hierarchy-aware category filtering
   */
  async getProducts({ categoryId, subId, search, limit = 100, offset = 0, orgCode = config.orgCode } = {}) {
    let targetCategoryIds = null;
    const filterTarget = subId || categoryId;
    const org = orgClause('org_code', orgCode);
    const orgP = orgClause('p.org_code', orgCode);

    if (filterTarget && filterTarget !== 'All' && filterTarget !== 'all') {
      const [allCats] = await pool.query(
        `SELECT id, parent_id, type, category, url_slug FROM tb_pdt_categories WHERE status = 'live' AND ${org.clause}`,
        org.params
      );

      const isNum = !isNaN(Number(filterTarget));
      const matchedRootIds = new Set();
      if (isNum) {
        matchedRootIds.add(Number(filterTarget));
      } else {
        const rawTarget = String(filterTarget).trim().toLowerCase();
        const cleanTarget = rawTarget.replace(/-/g, ' ');
        for (const c of allCats) {
          const cSlug = String(c.url_slug || '').trim().toLowerCase();
          const cName = (c.category || '').toLowerCase();
          if ((cSlug && cSlug === rawTarget) || cName.includes(cleanTarget) || cleanTarget.includes(cName)) {
            matchedRootIds.add(c.id);
          }
        }
      }

      // Resolve all descendant category IDs
      const descendantIds = new Set(matchedRootIds);
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const c of allCats) {
          if (descendantIds.has(Number(c.parent_id)) && !descendantIds.has(Number(c.id))) {
            descendantIds.add(Number(c.id));
            expanded = true;
          }
        }
      }
      targetCategoryIds = Array.from(descendantIds);
    }

    await this.ensureProductColorColumns();
    let sql = `
      SELECT 
        p.id, p.org_code, p.parent_id AS category_id, p.sub_id, p.pdt_code AS code, p.url_slug, p.product AS name, 
        p.primary_img AS image, p.brand AS product_brand, p.default_colour AS product_default_colour, p.default_colour_id, p.colours AS product_colours, p.colour_ids, p.status,
        c.category AS direct_category_name,
        c.type AS direct_category_type,
        parent_cat.category AS parent_category_name,
        grandparent_cat.category AS grandparent_category_name,
        pi.desc AS description, pi.price, pi.features, pi.specs, pi.addl_features, pi.pdt_imgs, pi.variants AS info_variants,
        pi.acces, pi.related_pdts, pi.brand, pi.default_colour, pi.colours, pi.kits
      FROM tb_pdt_products p
      LEFT JOIN tb_pdt_categories c ON p.parent_id = c.id
      LEFT JOIN tb_pdt_categories parent_cat ON c.parent_id = parent_cat.id
      LEFT JOIN tb_pdt_categories grandparent_cat ON parent_cat.parent_id = grandparent_cat.id
      LEFT JOIN tb_pdt_product_info pi ON p.id = pi.pdt_id
      WHERE p.status = 'live' AND ${orgP.clause}
        AND (c.id IS NULL OR LOWER(TRIM(c.status)) = 'live')
        AND (parent_cat.id IS NULL OR LOWER(TRIM(parent_cat.status)) = 'live')
        AND (grandparent_cat.id IS NULL OR LOWER(TRIM(grandparent_cat.status)) = 'live')
    `;
    const params = [...orgP.params];

    if (targetCategoryIds && targetCategoryIds.length > 0) {
      sql += ` AND (p.parent_id IN (?) OR p.sub_id IN (?))`;
      params.push(targetCategoryIds, targetCategoryIds);
    } else if (filterTarget && (!targetCategoryIds || targetCategoryIds.length === 0)) {
      sql += ` AND (p.product LIKE ? OR p.pdt_code LIKE ?)`;
      params.push(`%${filterTarget}%`, `%${filterTarget}%`);
    }

    if (search) {
      sql += ` AND (p.product LIKE ? OR p.pdt_code LIKE ? OR pi.desc LIKE ?)`;
      const term = `%${search}%`;
      params.push(term, term, term);
    }

    sql += ` ORDER BY p.sort_order ASC, p.id ASC LIMIT ? OFFSET ?`;
    params.push(Number(limit) || 100, Number(offset) || 0);

    const [rows] = await pool.query(sql, params);
    return rows.map((r) => {
      const categoryName = r.direct_category_type === 's2c'
        ? (r.grandparent_category_name || r.parent_category_name || r.direct_category_name)
        : (r.parent_category_name || r.direct_category_name || 'Architectural Hardware');

      const subcategoryName = r.direct_category_type === 's2c'
        ? (r.parent_category_name || r.direct_category_name)
        : (r.direct_category_type === 'sc' ? r.direct_category_name : '');

      return {
        ...r,
        category_name: categoryName,
        subcategory_name: subcategoryName,
        sub_subcategory_name: r.direct_category_name,
      };
    });
  },

  /**
   * Get single product by code or ID
   */
  async ensureProductColorColumns() {
    if (this._productColorColsChecked) return;
    const cols = [
      ['colour_ids', 'TEXT NULL'],
      ['default_colour_id', 'BIGINT UNSIGNED NULL'],
    ];
    let allOk = true;
    try {
      const [rows] = await pool.query('SHOW COLUMNS FROM `tb_pdt_products`');
      const existing = new Set((rows || []).map((r) => String(r.Field || '').toLowerCase()));
      for (const [col, def] of cols) {
        if (!existing.has(col.toLowerCase())) {
          await pool.query(`ALTER TABLE \`tb_pdt_products\` ADD COLUMN \`${col}\` ${def}`);
        }
      }
    } catch (_) {
      allOk = false;
    }
    if (allOk) this._productColorColsChecked = true;
  },

  async getProductByCodeOrId(codeOrId, orgCode = config.orgCode) {
    await this.ensureProductColorColumns();
    const isNum = !isNaN(Number(codeOrId));
    const numId = isNum ? Number(codeOrId) : -1;
    const orgP = orgClause('p.org_code', orgCode);
    const [rows] = await pool.query(
      `SELECT 
        p.id, p.org_code, p.parent_id AS category_id, p.sub_id, p.pdt_code AS code, p.url_slug, p.product AS name, 
        p.primary_img AS image, p.brand AS product_brand, p.default_colour AS product_default_colour, p.default_colour_id, p.colours AS product_colours, p.colour_ids, p.status,
        c.category AS direct_category_name,
        c.type AS direct_category_type,
        c.parent_id AS direct_parent_id,
        c.catalog_id AS direct_catalog_id,
        parent_cat.id AS parent_cat_id,
        parent_cat.category AS parent_category_name,
        parent_cat.catalog_id AS parent_catalog_id,
        grandparent_cat.id AS grandparent_cat_id,
        grandparent_cat.category AS grandparent_category_name,
        grandparent_cat.catalog_id AS grandparent_catalog_id,
        pi.desc AS description, pi.price, pi.features, pi.specs, pi.addl_features, pi.pdt_imgs, pi.variants AS info_variants,
        pi.acces, pi.related_pdts, pi.brand, pi.default_colour, pi.colours, pi.kits
      FROM tb_pdt_products p
      LEFT JOIN tb_pdt_categories c ON p.parent_id = c.id
      LEFT JOIN tb_pdt_categories parent_cat ON c.parent_id = parent_cat.id
      LEFT JOIN tb_pdt_categories grandparent_cat ON parent_cat.parent_id = grandparent_cat.id
      LEFT JOIN tb_pdt_product_info pi ON p.id = pi.pdt_id
      WHERE (
        p.pdt_code = ?
        OR p.id = ?
        OR LOWER(p.url_slug) = LOWER(?)
        OR p.id = (SELECT v2.pdt_id FROM tb_pdt_variants v2 WHERE LOWER(v2.url_slug) = LOWER(?) AND LOWER(TRIM(v2.status)) IN ('live', 'active', '1') LIMIT 1)
      ) AND p.status = 'live' AND ${orgP.clause}
        AND (c.id IS NULL OR LOWER(TRIM(c.status)) = 'live')
        AND (parent_cat.id IS NULL OR LOWER(TRIM(parent_cat.status)) = 'live')
        AND (grandparent_cat.id IS NULL OR LOWER(TRIM(grandparent_cat.status)) = 'live')
      LIMIT 1`,
      [String(codeOrId), numId, String(codeOrId).trim(), String(codeOrId).trim(), ...orgP.params]
    );

    if (!rows[0]) return null;
    const r = rows[0];
    const categoryName = r.direct_category_type === 's2c'
      ? (r.grandparent_category_name || r.parent_category_name || r.direct_category_name)
      : (r.parent_category_name || r.direct_category_name || 'Architectural Hardware');

    const subcategoryName = r.direct_category_type === 's2c'
      ? (r.parent_category_name || r.direct_category_name)
      : (r.direct_category_type === 'sc' ? r.direct_category_name : '');

    const rootCategoryId = r.direct_category_type === 's2c'
      ? (r.grandparent_cat_id || r.parent_cat_id || r.category_id)
      : (r.direct_category_type === 'sc' ? (r.parent_cat_id || r.category_id) : r.category_id);

    const subcategoryId = r.direct_category_type === 's2c'
      ? (r.parent_cat_id || r.direct_parent_id || r.sub_id || r.category_id)
      : (r.direct_category_type === 'sc' ? r.category_id : (r.sub_id || null));

    const subSubcategoryId = r.direct_category_type === 's2c' ? r.category_id : null;

    return {
      ...r,
      category_name: categoryName,
      subcategory_name: subcategoryName,
      sub_subcategory_name: r.direct_category_name,
      root_category_id: rootCategoryId,
      subcategory_id: subcategoryId,
      sub_subcategory_id: subSubcategoryId,
      catalog_id: r.direct_catalog_id || r.parent_catalog_id || r.grandparent_catalog_id || null,
    };
  },

  /**
   * Get variants for a single product
   */
  async getProductVariants(pdtId) {
    const [rows] = await pool.query(
      `SELECT v.id, v.pdt_id, v.var_code AS code, v.name, v.colour, v.price, v.sku, v.primary_img AS image, v.imgs, v.status, v.sort_order
       FROM tb_pdt_variants v
       INNER JOIN tb_pdt_products p ON p.id = v.pdt_id AND LOWER(TRIM(p.status)) = 'live'
       WHERE v.pdt_id = ? AND (v.status IS NULL OR TRIM(v.status) = '' OR LOWER(TRIM(v.status)) IN ('live', 'active', '1'))
       ORDER BY v.sort_order ASC, v.id ASC`,
      [Number(pdtId)]
    );
    return rows;
  },

  /**
   * Batch-fetch live variants for multiple products
   */
  async getVariantsByProductIds(pdtIds = []) {
    const ids = [...new Set(pdtIds.map((id) => Number(id)).filter((id) => !isNaN(id) && id > 0))];
    if (ids.length === 0) return [];
    const [rows] = await pool.query(
      `SELECT v.id, v.pdt_id, v.var_code AS code, v.name, v.colour, v.price, v.sku, v.primary_img AS image, v.imgs, v.status, v.sort_order
       FROM tb_pdt_variants v
       INNER JOIN tb_pdt_products p ON p.id = v.pdt_id AND LOWER(TRIM(p.status)) = 'live'
       WHERE v.pdt_id IN (?) AND (v.status IS NULL OR TRIM(v.status) = '' OR LOWER(TRIM(v.status)) IN ('live', 'active', '1'))
       ORDER BY v.sort_order ASC, v.id ASC`,
      [ids]
    );
    return rows;
  },

  /**
   * Optional lookup of hex swatch codes if tb_pdt_commons_colors is synced in web_schema
   */
  async getCommonsColorMap(orgCode = config.orgCode) {
    try {
      const org = orgClause('org_code', orgCode);
      const [rows] = await pool.query(
        `SELECT id, LOWER(TRIM(name)) AS color_key, name, hex_code, image_url FROM tb_pdt_commons_colors WHERE (status IS NULL OR LOWER(TRIM(status)) NOT IN ('deleted', 'inactive', 'archived')) AND ${org.clause}`,
        org.params
      );
      const map = { byId: {} };
      for (const r of rows) {
        const meta = { id: Number(r.id), name: r.name || '', hexCode: r.hex_code || '', colorImage: r.image_url || '' };
        if (r.color_key) map[r.color_key] = meta;
        if (r.id) map.byId[Number(r.id)] = meta;
      }
      return map;
    } catch {
      return { byId: {} };
    }
  },

  /**
   * Get catalogs
   */
  async ensureCatalogColumns() {
    if (this._catalogMetaColsChecked) return;
    const cols = [
      ['orientation', "VARCHAR(20) NOT NULL DEFAULT 'portrait'"],
      ['edition', 'VARCHAR(120) NULL'],
      ['page_count', 'VARCHAR(120) NULL'],
      ['updated_badge', 'VARCHAR(120) NULL'],
    ];
    let allOk = true;
    try {
      const [rows] = await pool.query('SHOW COLUMNS FROM `tb_web_catalogs`');
      const existing = new Set((rows || []).map((r) => String(r.Field || '').toLowerCase()));
      for (const [col, def] of cols) {
        if (!existing.has(col.toLowerCase())) {
          await pool.query(`ALTER TABLE \`tb_web_catalogs\` ADD COLUMN \`${col}\` ${def}`);
        }
      }
    } catch (_) {
      allOk = false;
    }
    if (allOk) this._catalogMetaColsChecked = true;
  },

  async getCatalogs(category = null, orgCode = config.orgCode) {
    await this.ensureCatalogColumns();
    const org = orgClause('org_code', orgCode);
    let sql = `
      SELECT id, org_code, name AS title, category, orientation, edition, page_count, updated_badge,
             file_url AS downloadUrl, file_url, file_url_priced, file_url_priced AS downloadUrlPriced,
             thumbnail_img AS image, publish_year, product_page_thumbnail,
             page_name, image_1, image_2, page_groups, status, synced_at
      FROM tb_web_catalogs
      WHERE status = 'live' AND ${org.clause}
    `;
    const params = [...org.params];
    if (category && category !== 'all') {
      sql += ` AND LOWER(category) = LOWER(?)`;
      params.push(category);
    }
    sql += ` ORDER BY id ASC`;
    const [rows] = await pool.query(sql, params);
    return rows;
  },

  /**
   * Get live explore spaces
   */
  async getSpaces(orgCode = config.orgCode) {
    const org = orgClause('org_code', orgCode);
    const [rows] = await pool.query(
      `SELECT id, org_code, title AS name, title, description, image_url AS img, image_url, view, sort_order
       FROM tb_web_spaces
       WHERE status = 'live' AND (view = 'view' OR view IS NULL) AND ${org.clause}
       ORDER BY sort_order ASC, id ASC`,
      org.params
    );
    return rows;
  },

  /**
   * Get hotspots with linked product info for a space
   */
  async getSpaceHotspots(spaceId) {
    await this.ensureProductColorColumns();
    const [rows] = await pool.query(
      `SELECT 
         h.id,
         h.space_id,
         h.product_id,
         h.product_code AS c,
         h.x_pos AS x,
         h.y_pos AS y,
         h.label,
         h.sort_order,
         p.id AS resolved_pdt_id,
         p.product AS product_name,
         p.primary_img AS product_img,
         p.default_colour AS product_default_colour,
         p.default_colour_id,
         p.colours AS product_colours,
         p.colour_ids,
         pi.desc AS product_desc,
         pi.price AS product_price,
         pi.features AS product_features,
         pi.specs AS product_specs,
         pi.pdt_imgs AS product_common_imgs,
         pi.variants AS product_variants,
         pi.default_colour AS info_default_colour,
         pi.colours AS info_colours
       FROM tb_web_space_hotspots h
       INNER JOIN tb_pdt_products p ON p.id = COALESCE(
         (SELECT p1.id FROM tb_pdt_products p1 WHERE h.product_id IS NOT NULL AND h.product_id > 0 AND p1.id = h.product_id AND LOWER(TRIM(p1.status)) = 'live' LIMIT 1),
         (SELECT p2.id FROM tb_pdt_products p2 WHERE h.product_code IS NOT NULL AND h.product_code != '' AND p2.pdt_code COLLATE utf8mb4_general_ci = h.product_code COLLATE utf8mb4_general_ci AND LOWER(TRIM(p2.status)) = 'live' ORDER BY p2.id DESC LIMIT 1)
       )
       LEFT JOIN tb_pdt_product_info pi ON pi.id = (SELECT MAX(pi2.id) FROM tb_pdt_product_info pi2 WHERE pi2.pdt_id = p.id)
       WHERE h.space_id = ?
       ORDER BY h.sort_order ASC, h.id ASC`,
      [spaceId]
    );
    return rows;
  },

  /**
   * Create or update space with hotspots
   */
  async saveSpace(spaceData, orgCode = config.orgCode) {
    const { id, name, title, description = '', img, image = '', pts = [] } = spaceData;
    const finalTitle = title || name || 'New Space';
    const finalImg = img || image || '';
    let spaceId = id ? Number(id) : null;

    if (spaceId) {
      await pool.query(
        `UPDATE tb_web_spaces SET title = ?, image_url = ?, description = ?, synced_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [finalTitle, finalImg, description, spaceId]
      );
      await pool.query(`DELETE FROM tb_web_space_hotspots WHERE space_id = ?`, [spaceId]);
    } else {
      const [res] = await pool.query(
        `INSERT INTO tb_web_spaces (org_code, title, description, image_url, status, synced_at)
         VALUES (?, ?, ?, ?, 'live', CURRENT_TIMESTAMP)`,
        [orgCode, finalTitle, description, finalImg]
      );
      spaceId = res.insertId;
    }

    if (Array.isArray(pts) && pts.length > 0) {
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        await pool.query(
          `INSERT INTO tb_web_space_hotspots (space_id, product_code, x_pos, y_pos, label, sort_order)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [spaceId, pt.c || pt.product_code || '', Number(pt.x) || 0, Number(pt.y) || 0, pt.label || pt.c || '', i + 1]
        );
      }
    }

    return spaceId;
  },

  /**
   * Delete a space and its hotspots
   */
  async deleteSpace(spaceId) {
    await pool.query(`DELETE FROM tb_web_space_hotspots WHERE space_id = ?`, [Number(spaceId)]);
    await pool.query(`DELETE FROM tb_web_spaces WHERE id = ?`, [Number(spaceId)]);
    return true;
  },

  /**
   * Get all live & visible videos from tb_web_videos
   */
  async getVideos(orgCode = config.orgCode) {
    const org = orgClause('org_code', orgCode);
    const [rows] = await pool.query(
      `SELECT id, org_code, title, subtitle, category, sub_category, year, duration,
              description, thumbnail_img, video_url, featured_type, featured_tag,
              view, status, sort_order
       FROM tb_web_videos
       WHERE status = 'live' AND view = 'view'
         AND ${org.clause}
       ORDER BY sort_order ASC, id DESC`,
      org.params
    );
    return rows;
  },

  /**
   * Ensure career metadata columns exist on web_schema.tb_web_careers
   */
  async ensureCareersColumns() {
    if (this._careersColsChecked) return;
    const cols = [
      ['experience', 'VARCHAR(160) NULL'],
      ['qualification', 'VARCHAR(255) NULL'],
      ['salary_range', 'VARCHAR(160) NULL'],
      ['view', "VARCHAR(20) NOT NULL DEFAULT 'view'"],
      ['created_at', 'TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP'],
    ];
    let allOk = true;
    try {
      const [existing] = await pool.query('SHOW COLUMNS FROM `tb_web_careers`');
      const existingSet = new Set((existing || []).map((r) => String(r.Field || '').toLowerCase()));
      for (const [colName, colDef] of cols) {
        if (!existingSet.has(colName.toLowerCase())) {
          await pool.query(`ALTER TABLE \`tb_web_careers\` ADD COLUMN \`${colName}\` ${colDef}`);
        }
      }
    } catch (_) {
      allOk = false;
    }
    if (allOk) this._careersColsChecked = true;
  },

  /**
   * Get all live career openings from tb_web_careers
   */
  async getCareers(orgCode = config.orgCode) {
    await this.ensureCareersColumns();
    const org = orgClause('org_code', orgCode);
    const [rows] = await pool.query(
      `SELECT id, org_code, title, department, location, employment_type,
              experience, qualification, salary_range,
              description, requirements, apply_link, status, created_at, synced_at
       FROM tb_web_careers
       WHERE status = 'live'
         AND (view IS NULL OR view != 'hide')
         AND ${org.clause}
       ORDER BY id DESC`,
      org.params
    );
    return rows;
  },

  /**
   * Get storefront settings from tb_web_settings
   */
  async getSiteSettings() {
    try {
      const [rows] = await pool.query(`SELECT setting_key, setting_value FROM tb_web_settings`);
      const map = {};
      for (const r of rows) {
        map[r.setting_key] = r.setting_value;
      }
      return map;
    } catch {
      return {};
    }
  },

  async ensureBlogsColumns() {
    if (this._blogsColsChecked) return;
    let allOk = true;
    try {
      const [existing] = await pool.query('SHOW COLUMNS FROM `tb_web_blogs`');
      const existingSet = new Set((existing || []).map((r) => String(r.Field || '').toLowerCase()));
      if (!existingSet.has('view')) {
        await pool.query("ALTER TABLE `tb_web_blogs` ADD COLUMN `view` VARCHAR(20) NOT NULL DEFAULT 'view'");
      }
    } catch (_) {
      allOk = false;
    }
    if (allOk) this._blogsColsChecked = true;
  },

  /**
   * Get live blog articles from tb_web_blogs + tb_web_blog_content
   */
  async getBlogs(orgCode = config.orgCode, { category = null, search = null } = {}) {
    await this.ensureBlogsColumns();
    const orgB = orgClause('b.org_code', orgCode);
    let sql = `
      SELECT b.id, b.org_code, b.highlighter, b.title, b.description, b.written_by,
             b.status, b.content_version, b.created_at, b.synced_at,
             bc.primary_image, bc.post_content, bc.related_links, bc.related_posts
      FROM tb_web_blogs b
      LEFT JOIN tb_web_blog_content bc ON b.id = bc.blog_id
      WHERE b.status = 'live'
        AND (b.view IS NULL OR b.view != 'hide')
        AND ${orgB.clause}
    `;
    const params = [...orgB.params];
    if (category && category !== 'All') {
      sql += ` AND LOWER(b.highlighter) = LOWER(?)`;
      params.push(category);
    }
    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      sql += ` AND (b.title LIKE ? OR b.description LIKE ? OR b.highlighter LIKE ?)`;
      params.push(term, term, term);
    }
    sql += ` ORDER BY b.id DESC`;
    const [rows] = await pool.query(sql, params);
    return rows;
  },

  /**
   * Get single live blog detail by numeric ID or url_slug
   */
  async getBlogByIdOrSlug(idOrSlug, orgCode = config.orgCode) {
    await this.ensureBlogsColumns();
    const clean = String(idOrSlug || '').trim();
    if (!clean) return null;
    const isNum = /^\d+$/.test(clean);
    const orgB = orgClause('b.org_code', orgCode);
    let baseSql = `
      SELECT b.id, b.org_code, b.highlighter, b.title, b.description, b.written_by,
             b.status, b.content_version, b.created_at, b.synced_at,
             bc.primary_image, bc.post_content, bc.related_links, bc.related_posts
      FROM tb_web_blogs b
      LEFT JOIN tb_web_blog_content bc ON b.id = bc.blog_id
      WHERE b.status = 'live'
        AND (b.view IS NULL OR b.view != 'hide')
        AND ${orgB.clause}
    `;
    if (isNum) {
      const [rows] = await pool.query(`${baseSql} AND b.id = ? LIMIT 1`, [...orgB.params, Number(clean)]);
      if (rows.length > 0) return rows[0];
    }
    // Fallback / slug lookup across post_content JSON or title slug
    const [allRows] = await pool.query(`${baseSql} ORDER BY b.id DESC`, orgB.params);
    const needle = clean.toLowerCase();
    return (
      allRows.find((r) => {
        if (String(r.id) === clean) return true;
        if (r.post_content && typeof r.post_content === 'string' && r.post_content.trim().startsWith('{')) {
          try {
            const p = JSON.parse(r.post_content);
            if (p.url_slug && String(p.url_slug).toLowerCase() === needle) return true;
            if (p.blog_id && String(p.blog_id).toLowerCase() === needle) return true;
          } catch (_) {}
        }
        const computedSlug = String(r.title || '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)+/g, '');
        return computedSlug === needle;
      }) || null
    );
  },

  /**
   * Get product codes/names that are not live (inactive/deleted/archived/draft)
   */
  async getInactiveProductMarkers(orgCode = config.orgCode) {
    const org = orgClause('p.org_code', orgCode);
    const [rows] = await pool.query(
      `SELECT p.pdt_code, p.product, p.status,
              c.id AS c_id, c.status AS c_status,
              pc.id AS pc_id, pc.status AS pc_status,
              gpc.id AS gpc_id, gpc.status AS gpc_status
       FROM tb_pdt_products p
       LEFT JOIN tb_pdt_categories c ON p.parent_id = c.id
       LEFT JOIN tb_pdt_categories pc ON c.parent_id = pc.id
       LEFT JOIN tb_pdt_categories gpc ON pc.parent_id = gpc.id
       WHERE ${org.clause}`,
      org.params
    );
    const liveCodes = new Set();
    const inactiveCodes = new Set();
    for (const r of rows || []) {
      const st = String(r.status || '').trim().toLowerCase();
      const catsLive =
        (!r.c_id || String(r.c_status || '').trim().toLowerCase() === 'live') &&
        (!r.pc_id || String(r.pc_status || '').trim().toLowerCase() === 'live') &&
        (!r.gpc_id || String(r.gpc_status || '').trim().toLowerCase() === 'live');
      const code = String(r.pdt_code || '').trim().toLowerCase();
      const name = String(r.product || '').trim().toLowerCase();
      if (st === 'live' && catsLive) {
        if (code) liveCodes.add(code);
        if (name) liveCodes.add(name);
      } else {
        if (code) inactiveCodes.add(code);
        if (name) inactiveCodes.add(name);
      }
    }
    for (const c of liveCodes) inactiveCodes.delete(c);
    return inactiveCodes;
  },

  /**
   * Get all live visible website notifications for storefront header bell dropdown
   */
  async getWebNotifications(orgCode = config.orgCode) {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS tb_web_notifications (
          id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
          org_code varchar(50) NOT NULL DEFAULT 'taiton',
          title varchar(255) NOT NULL,
          description text DEFAULT NULL,
          link varchar(1000) DEFAULT NULL,
          image_url varchar(1000) DEFAULT NULL,
          view enum('view','hide') NOT NULL DEFAULT 'view',
          status varchar(50) NOT NULL DEFAULT 'live',
          sort_order int(11) NOT NULL DEFAULT 0,
          content_version int(11) NOT NULL DEFAULT 1,
          created_by bigint(20) unsigned DEFAULT 0,
          created_by_name varchar(160) DEFAULT NULL,
          created_at timestamp NOT NULL DEFAULT current_timestamp(),
          updated_at timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
          PRIMARY KEY (id),
          KEY ix_web_notif_org_status (org_code, status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);
      const [notifCols] = await pool.query('SHOW COLUMNS FROM `tb_web_notifications`');
      const notifSet = new Set((notifCols || []).map((r) => String(r.Field || '').toLowerCase()));
      for (const [colName, colDef] of [
        ['org_code', "varchar(50) NOT NULL DEFAULT 'taiton'"],
        ['title', 'varchar(255) NOT NULL'],
        ['description', 'text DEFAULT NULL'],
        ['link', 'varchar(1000) DEFAULT NULL'],
        ['image_url', 'varchar(1000) DEFAULT NULL'],
        ['view', "enum('view','hide') NOT NULL DEFAULT 'view'"],
        ['status', "varchar(50) NOT NULL DEFAULT 'live'"],
        ['sort_order', 'int(11) NOT NULL DEFAULT 0'],
        ['content_version', 'int(11) NOT NULL DEFAULT 1'],
        ['created_by', 'bigint(20) unsigned DEFAULT 0'],
        ['created_by_name', 'varchar(160) DEFAULT NULL'],
        ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
        ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp()'],
      ]) {
        if (!notifSet.has(colName.toLowerCase())) {
          await pool.query(`ALTER TABLE \`tb_web_notifications\` ADD COLUMN \`${colName}\` ${colDef}`);
        }
      }
    } catch (_) {}
    try {
      await pool.query(
        `UPDATE tb_web_notifications
         SET status = 'inactive'
         WHERE status = 'live'
           AND COALESCE(updated_at, created_at) < DATE_SUB(NOW(), INTERVAL 7 DAY)`
      );
    } catch (_) {}
    const org = orgClause('org_code', orgCode);
    const [rows] = await pool.query(
      `SELECT id, org_code, title, description, link, image_url, sort_order, created_at, updated_at
       FROM tb_web_notifications
       WHERE status = 'live' AND (view = 'view' OR view IS NULL)
         AND COALESCE(updated_at, created_at) >= DATE_SUB(NOW(), INTERVAL 7 DAY)
         AND ${org.clause}
       ORDER BY sort_order ASC, id DESC`,
      org.params
    );
    return rows;
  },
};

module.exports = catalogQueries;
