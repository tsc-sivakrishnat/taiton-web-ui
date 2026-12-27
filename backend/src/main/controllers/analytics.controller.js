const analyticsService = require('../services/analytics.service');
const config = require('../../config');
const logger = require('../../utils/logger');

class AnalyticsController {
  async recordVisit(req, res) {
    try {
      const { route, title, itemType, item_type, itemId, item_id, sessionId, session_id } = req.body || {};
      const headerSession = req.headers['x-analytics-session-id'];
      const clientFallback = `anon:${req.ip || ''}|${String(req.get('user-agent') || '').slice(0, 120)}`;
      const resolvedSessionId = String(sessionId || session_id || headerSession || clientFallback).trim().slice(0, 160);

      const result = await analyticsService.recordVisit({
        orgCode: config.orgCode,
        route: route || '/',
        title: title || '',
        itemType: itemType || item_type || 'page',
        itemId: itemId ?? item_id ?? null,
        sessionId: resolvedSessionId,
      });
      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      logger.warn('AnalyticsController.recordVisit error:', error.message);
      return res.status(200).json({ success: false, recorded: false });
    }
  }
}

module.exports = new AnalyticsController();
