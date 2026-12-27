const { pool } = require('../../resources/connection');
const config = require('../../config');
const logger = require('../../utils/logger');

let _tableReady = false;
const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSION_ENTRIES = 50000;
const _sessionVisits = new Map();

function pruneSessionVisits(now = Date.now()) {
  for (const [key, expiresAt] of _sessionVisits.entries()) {
    if (expiresAt <= now) {
      _sessionVisits.delete(key);
    }
  }
  while (_sessionVisits.size > MAX_SESSION_ENTRIES) {
    const oldestKey = _sessionVisits.keys().next().value;
    if (!oldestKey) break;
    _sessionVisits.delete(oldestKey);
  }
}

async function ensureAnalyticsTable() {
  if (_tableReady) return;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS tb_web_analytics (
        id int NOT NULL AUTO_INCREMENT,
        org_code varchar(100) NOT NULL DEFAULT 'taiton',
        page_route varchar(255) NOT NULL,
        page_title varchar(255) DEFAULT NULL,
        item_type varchar(50) NOT NULL DEFAULT 'page',
        item_id varchar(100) DEFAULT NULL,
        views_count int NOT NULL DEFAULT 1,
        created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_web_analytics_route (org_code, item_type, page_route),
        KEY idx_org_analytics (org_code, item_type)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    const [cols] = await pool.query('SHOW COLUMNS FROM tb_web_analytics');
    const colSet = new Set((cols || []).map((c) => String(c.Field || '').toLowerCase()));
    const requiredCols = [
      ['org_code', "varchar(100) NOT NULL DEFAULT 'taiton'"],
      ['page_route', "varchar(255) NOT NULL DEFAULT '/'"],
      ['page_title', 'varchar(255) DEFAULT NULL'],
      ['item_type', "varchar(50) NOT NULL DEFAULT 'page'"],
      ['item_id', 'varchar(100) DEFAULT NULL'],
      ['views_count', 'int NOT NULL DEFAULT 1'],
      ['created_at', 'timestamp NULL DEFAULT CURRENT_TIMESTAMP'],
      ['updated_at', 'timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP'],
    ];
    for (const [colName, colDef] of requiredCols) {
      if (!colSet.has(colName)) {
        await pool.query(`ALTER TABLE tb_web_analytics ADD COLUMN \`${colName}\` ${colDef}`);
        colSet.add(colName);
      }
    }

    const [idxRows] = await pool.query('SHOW INDEX FROM tb_web_analytics');
    const hasUnique = Array.isArray(idxRows) && idxRows.some((r) => String(r.Key_name || '') === 'uq_web_analytics_route');
    if (!hasUnique) {
      await pool.query(`
        UPDATE tb_web_analytics
        SET org_code = COALESCE(NULLIF(TRIM(org_code), ''), ?),
            item_type = COALESCE(NULLIF(TRIM(item_type), ''), 'page')
      `, [config.orgCode || 'taiton']);
      await pool.query(
        'ALTER TABLE tb_web_analytics ADD UNIQUE KEY uq_web_analytics_route (org_code, item_type, page_route)'
      );
    }
    _tableReady = true;
  } catch (err) {
    logger.warn('[AnalyticsService.ensureAnalyticsTable] warning:', err.message);
  }
}

class AnalyticsService {
  async recordVisit({ orgCode = config.orgCode, route = '/', title = '', itemType = 'page', itemId = null, sessionId = '' } = {}) {
    const cleanRoute = String(route || '/').trim().slice(0, 255);
    if (!cleanRoute || cleanRoute.startsWith('/api') || cleanRoute.startsWith('/uploads')) {
      return { recorded: false };
    }
    if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|map|woff2?|ttf|eot|pdf|xml|txt)$/i.test(cleanRoute)) {
      return { recorded: false };
    }

    const cleanOrg = String(orgCode || config.orgCode || 'taiton').trim().slice(0, 100) || 'taiton';
    const cleanType = String(itemType || 'page').trim().toLowerCase() === 'product' ? 'product' : 'page';
    const cleanTitle = title ? String(title).trim().slice(0, 255) : null;
    const cleanItemId = itemId !== null && itemId !== undefined && String(itemId).trim() !== ''
      ? String(itemId).trim().slice(0, 100)
      : null;
    const cleanSessionId = String(sessionId || '').trim().slice(0, 160);

    let sessionKey = null;
    if (cleanSessionId) {
      const now = Date.now();
      sessionKey = `${cleanOrg}|${cleanType}|${cleanRoute}|${cleanSessionId}`;
      const existingExpiry = _sessionVisits.get(sessionKey);
      if (existingExpiry && existingExpiry > now) {
        _sessionVisits.set(sessionKey, now + SESSION_TTL_MS);
        return { recorded: false, deduplicated: true };
      }
      if (_sessionVisits.size > 5000) {
        pruneSessionVisits(now);
      }
      _sessionVisits.set(sessionKey, now + SESSION_TTL_MS);
    }

    try {
      await ensureAnalyticsTable();

      await pool.query(
        `INSERT INTO tb_web_analytics (org_code, page_route, page_title, item_type, item_id, views_count)
         VALUES (?, ?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           views_count = views_count + 1,
           page_title = COALESCE(NULLIF(VALUES(page_title), ''), page_title),
           item_id = COALESCE(NULLIF(VALUES(item_id), ''), item_id),
           updated_at = CURRENT_TIMESTAMP`,
        [cleanOrg, cleanRoute, cleanTitle, cleanType, cleanItemId]
      );

      return { recorded: true };
    } catch (err) {
      if (sessionKey) _sessionVisits.delete(sessionKey);
      throw err;
    }
  }
}

module.exports = new AnalyticsService();
