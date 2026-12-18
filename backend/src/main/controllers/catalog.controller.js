const fs = require('fs');
const path = require('path');
const catalogService = require('../services/catalog.service');
const config = require('../../config');
const logger = require('../../utils/logger');

class CatalogController {
  // GET /api/categories
  async getCategories(req, res) {
    try {
      const orgCode = config.orgCode;
      const result = await catalogService.getCategories(orgCode);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getCategories error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve categories' });
    }
  }

  // GET /api/subcategories
  async getSubcategories(req, res) {
    try {
      const catId = req.query.catId || req.query.categoryId || req.query.cat || req.query.category_id || null;
      const result = await catalogService.getSubcategories(catId, config.orgCode);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getSubcategories error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve subcategories' });
    }
  }

  // GET /api/products
  async getProducts(req, res) {
    try {
      const categoryId = req.query.catId || req.query.categoryId || req.query.cat || req.query.category;
      const subId = req.query.subId || req.query.subcategory || req.query.sub;
      const { search, limit, offset } = req.query;

      const parsedLimit = limit !== undefined ? Math.max(1, Math.min(200, parseInt(limit, 10) || 100)) : 100;
      const parsedOffset = offset !== undefined ? Math.max(0, parseInt(offset, 10) || 0) : 0;

      const result = await catalogService.getProducts({
        categoryId,
        subId,
        search: search ? String(search).trim() : undefined,
        limit: parsedLimit,
        offset: parsedOffset,
        orgCode: config.orgCode,
      });
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getProducts error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve products' });
    }
  }

  // GET /api/products/:idOrCode
  async getProductByIdOrCode(req, res) {
    try {
      const { idOrCode } = req.params;
      if (!idOrCode || !String(idOrCode).trim()) {
        return res.status(400).json({ success: false, message: 'Product ID or Code is required' });
      }
      const result = await catalogService.getProductDetail(String(idOrCode).trim(), config.orgCode);
      if (!result.success) {
        return res.status(404).json(result);
      }
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getProductByIdOrCode error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve product details' });
    }
  }

  // GET /api/catalogs
  async getCatalogs(req, res) {
    try {
      const { category } = req.query;
      const result = await catalogService.getCatalogs(category ? String(category).trim() : null, config.orgCode);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getCatalogs error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve catalogs' });
    }
  }

  // GET /api/spaces
  async getSpaces(req, res) {
    try {
      const orgCode = config.orgCode;
      const result = await catalogService.getSpaces(orgCode);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getSpaces error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve spaces' });
    }
  }

  // GET /api/spaces/:id
  async getSpaceById(req, res) {
    try {
      const { id } = req.params;
      const orgCode = config.orgCode;
      const result = await catalogService.getSpaces(orgCode);
      const space = (result.spaces || []).find((s) => String(s.id) === String(id));
      if (!space) {
        return res.status(404).json({ success: false, message: `Space #${id} not found` });
      }
      return res.status(200).json({ success: true, space });
    } catch (error) {
      logger.error('CatalogController.getSpaceById error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve space' });
    }
  }

  // POST /api/spaces
  async saveSpace(req, res) {
    try {
      const orgCode = config.orgCode;
      if (!req.body || typeof req.body !== 'object') {
        return res.status(400).json({ success: false, message: 'Invalid space payload' });
      }
      const result = await catalogService.saveSpace(req.body, orgCode);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.saveSpace error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to save space' });
    }
  }

  // DELETE /api/spaces/:id
  async deleteSpace(req, res) {
    try {
      const { id } = req.params;
      if (!id) {
        return res.status(400).json({ success: false, message: 'Space ID is required' });
      }
      const result = await catalogService.deleteSpace(id);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.deleteSpace error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to delete space' });
    }
  }

  // GET /api/videos
  async getVideos(req, res) {
    try {
      const orgCode = config.orgCode;
      const result = await catalogService.getVideos(orgCode);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getVideos error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve videos' });
    }
  }

  // GET /api/careers
  async getCareers(req, res) {
    try {
      const orgCode = config.orgCode;
      const result = await catalogService.getCareers(orgCode);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getCareers error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve careers' });
    }
  }

  // GET /api/settings
  async getSiteSettings(req, res) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const result = await catalogService.getSiteSettings();
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getSiteSettings error:', error.message);
      return res.status(200).json({ success: true, settings: { priceVisibility: 'logged_in' } });
    }
  }

  // GET /api/blogs
  async getBlogs(req, res) {
    try {
      const orgCode = config.orgCode;
      const { category, search } = req.query;
      const result = await catalogService.getBlogs(orgCode, { category, search });
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getBlogs error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve blogs', blogs: [] });
    }
  }

  // GET /api/blogs/:id
  async getBlogDetail(req, res) {
    try {
      const orgCode = config.orgCode;
      const { id } = req.params;
      const result = await catalogService.getBlogDetail(id, orgCode);
      if (!result.success || !result.blog) {
        return res.status(404).json(result);
      }
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getBlogDetail error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve blog detail' });
    }
  }

  // GET /api/notifications & /api/web-notifications
  async getWebNotifications(req, res) {
    try {
      const orgCode = req.query.org_code || config.orgCode;
      const result = await catalogService.getWebNotifications(orgCode);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('CatalogController.getWebNotifications error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to retrieve notifications', notifications: [] });
    }
  }

  // GET /api/download?url=...&filename=...
  async downloadFile(req, res) {
    try {
      const rawUrl = String(req.query.url || '').trim();
      const rawName = String(req.query.filename || 'catalogue.pdf').trim();
      if (!rawUrl) {
        return res.status(400).json({ success: false, message: 'Missing download url' });
      }
      const safeName = rawName.replace(/[^a-zA-Z0-9._\-\s]/g, '').trim() || 'catalogue.pdf';

      // 1. Attempt local disk resolution inside shared or local uploads dirs
      const uploadsIdx = rawUrl.indexOf('/uploads/');
      const relUploadPath = uploadsIdx !== -1
        ? decodeURIComponent(rawUrl.slice(uploadsIdx + '/uploads/'.length)).replace(/^\/+/, '')
        : (rawUrl.startsWith('uploads/') ? decodeURIComponent(rawUrl.slice('uploads/'.length)).replace(/^\/+/, '') : '');

      if (relUploadPath) {
        const candidateDirs = [config.uploads?.sharedDir, config.uploads?.localDir].filter(Boolean);
        for (const baseDir of candidateDirs) {
          const baseResolved = path.resolve(baseDir);
          const candidatePath = path.resolve(baseResolved, relUploadPath);
          if (candidatePath.startsWith(baseResolved + path.sep) && fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
            return res.download(candidatePath, safeName);
          }
        }
      }

      // 2. Proxy remote HTTP/HTTPS file with Content-Disposition: attachment
      if (!/^https?:\/\//i.test(rawUrl)) {
        return res.status(404).json({ success: false, message: 'File not found' });
      }
      const upstream = await fetch(rawUrl);
      if (!upstream.ok) {
        return res.status(upstream.status).json({ success: false, message: 'Upstream file fetch failed' });
      }
      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('Content-Length', buffer.length);
      return res.send(buffer);
    } catch (error) {
      logger.error('CatalogController.downloadFile error:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to download file' });
    }
  }
}

module.exports = new CatalogController();
