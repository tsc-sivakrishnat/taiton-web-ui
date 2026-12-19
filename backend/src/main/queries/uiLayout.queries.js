const { pool } = require('../../resources/connection');

const uiLayoutQueries = {
  /**
   * Resolve page route ID by slug or ID
   */
  async getPageRouteId(slugOrId) {
    if (!slugOrId || slugOrId === 'home' || slugOrId === 'index') {
      return 23;
    }
    if (slugOrId === 'about' || slugOrId === 'about-us') {
      return 24;
    }
    if (slugOrId === 'blogs' || slugOrId === 'blogs-page') {
      return 25;
    }
    if (slugOrId === 'awards' || slugOrId === 'awards-and-achievements' || slugOrId === 'awards-achievements') {
      return 36;
    }
    if (slugOrId === 'events' || slugOrId === 'exhibitions-and-events' || slugOrId === 'exhibitions-events') {
      return 37;
    }
    if (slugOrId === 'videos' || slugOrId === 'videos-page') {
      try {
        const [vRows] = await pool.query(
          `SELECT DISTINCT c.page_route_id FROM tb_ui_components c WHERE c.component_key = 'featured-videos' AND c.status = 'active' LIMIT 1`
        );
        if (vRows.length > 0 && vRows[0].page_route_id) {
          return Number(vRows[0].page_route_id);
        }
      } catch {}
      return 39;
    }
    if (slugOrId === 'new-arrivals' || slugOrId === 'new_arrivals') {
      try {
        const [naRows] = await pool.query(
          `SELECT DISTINCT c.page_route_id FROM tb_ui_components c WHERE c.component_key IN ('new-arrivals', 'new_arrivals') AND c.status = 'active' LIMIT 1`
        );
        if (naRows.length > 0 && naRows[0].page_route_id) {
          return Number(naRows[0].page_route_id);
        }
      } catch {}
    }
    if (!isNaN(Number(slugOrId))) {
      return Number(slugOrId);
    }
    try {
      const [rows] = await pool.query(
        `SELECT id FROM tb_config_routes WHERE route = ? OR route = ? OR LOWER(page) LIKE ? LIMIT 1`,
        [`/${slugOrId}`, slugOrId, `%${slugOrId}%`]
      );
      if (rows.length > 0) {
        return rows[0].id;
      }
    } catch {
      // If tb_config_routes is not present in web_schema, use standard fallback
    }
    return 23;
  },

  async ensureUiLayoutKeys() {
    if (this._uiKeysChecked) return;
    const specs = [
      ['tb_ui_components', 'synced_at DESC'],
      ['tb_ui_templates', 'synced_at DESC'],
      ['tb_ui_page_components', "(status = 'live') DESC, synced_at DESC"],
      ['tb_ui_component_content', "synced_at DESC, (status = 'live') DESC"],
    ];
    try {
      for (const [tableName, orderExpr] of specs) {
        const [idx] = await pool.query(`SHOW INDEX FROM \`${tableName}\``);
        if (Array.isArray(idx) && idx.some((i) => i.Key_name === 'PRIMARY')) continue;
        const tmp = `__dedup_${tableName}`;
        await pool.query(`DROP TABLE IF EXISTS \`${tmp}\``);
        await pool.query(`CREATE TABLE \`${tmp}\` LIKE \`${tableName}\``);
        await pool.query(`ALTER TABLE \`${tmp}\` ADD PRIMARY KEY (id)`);
        await pool.query(`INSERT IGNORE INTO \`${tmp}\` SELECT * FROM \`${tableName}\` ORDER BY ${orderExpr}`);
        await pool.query(`TRUNCATE TABLE \`${tableName}\``);
        await pool.query(`ALTER TABLE \`${tableName}\` MODIFY COLUMN id BIGINT(20) UNSIGNED NOT NULL AUTO_INCREMENT, ADD PRIMARY KEY (id)`);
        await pool.query(`INSERT INTO \`${tableName}\` SELECT * FROM \`${tmp}\``);
        await pool.query(`DROP TABLE \`${tmp}\``);
      }
      this._uiKeysChecked = true;
    } catch (_) {
      this._uiKeysChecked = true;
    }
  },

  /**
   * Retrieve published component configurations for a page (Public Web UI)
   */
  async getPublishedPageConfig(orgCode, pageRouteId) {
    await this.ensureUiLayoutKeys();
    const [rows] = await pool.query(
      `SELECT 
         c.id as component_id,
         c.component_key,
         c.label as component_label,
         t.id as template_id,
         t.template_key as layout_id,
         t.label as layout_label,
         cnt.content_json,
         cnt.content_version,
         cnt.synced_at as updated_at
       FROM tb_ui_components c
       JOIN tb_ui_page_components pc 
         ON c.id = pc.component_id
        AND (LOWER(pc.org_code) = LOWER(?) OR (LOWER(?) IN ('tait', 'taiton', 'org_taiton') AND LOWER(pc.org_code) IN ('tait', 'taiton', 'org_taiton')))
        AND pc.status != 'inactive'
       JOIN tb_ui_component_content cnt 
         ON cnt.page_component_id = pc.id AND cnt.status = 'live'
       JOIN tb_ui_templates t 
         ON cnt.template_id = t.id
       WHERE c.page_route_id = ? AND c.status = 'active'
         AND LOWER(c.component_key) NOT IN ('solution-application-areas', 'solutions')
       ORDER BY cnt.synced_at DESC, cnt.id DESC, (LOWER(pc.org_code) = LOWER(?)) DESC, pc.sort_order ASC, c.id ASC`,
      [orgCode, orgCode, Number(pageRouteId), orgCode]
    );
    return rows;
  },
};

module.exports = uiLayoutQueries;

