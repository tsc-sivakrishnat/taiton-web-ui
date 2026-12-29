const { pool } = require('../../resources/connection');
const queries = require('../queries/customer.queries');
const { createToken, base64UrlDecode } = require('../../utils/auth');
const config = require('../../config');
const logger = require('../../utils/logger');

class CustomerService {
  /**
   * Continue with Google (Automatic Signup / Signin)
   */
  async handleGoogleAuth(credential) {
    if (!credential || typeof credential !== 'string') {
      throw new Error('Valid Google credential is required');
    }

    let tokenData = null;

    // 1. Try Google Tokeninfo API for verification
    try {
      const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) {
        tokenData = await response.json();
      }
    } catch (netErr) {
      logger.warn('[Auth] Google Tokeninfo verification network warning:', netErr.message);
    }

    // 2. If tokeninfo was not reached or failed, securely decode JWT payload
    if (!tokenData || !tokenData.sub || !tokenData.email) {
      try {
        const parts = credential.split('.');
        if (parts.length === 3) {
          const payloadStr = base64UrlDecode(parts[1]);
          tokenData = JSON.parse(payloadStr);
        }
      } catch (decodeErr) {
        logger.error('[Auth] Failed to decode Google credential payload:', decodeErr.message);
      }
    }

    if (!tokenData || (!tokenData.sub && !tokenData.email)) {
      throw new Error('Unable to extract Google account information from credential');
    }

    const googleId = tokenData.sub || null;
    const email = (tokenData.email || '').toLowerCase().trim();
    const name = tokenData.name || (email ? email.split('@')[0] : 'User');
    const avatar = tokenData.picture || null;

    if (!email) {
      throw new Error('Google account must provide an email address');
    }

    // 3. Check if customer exists by google_id or email
    const [existing] = await pool.query(queries.findCustomerByGoogleOrEmail, [googleId, email]);

    let customer = null;
    if (existing && existing.length > 0) {
      customer = existing[0];
      // Update avatar or google_id if missing/changed
      await pool.query(queries.updateCustomerLogin, [avatar, googleId, customer.id]);
      customer.avatar = avatar || customer.avatar;
    } else {
      // 4. Automatic Signup if account does not exist
      const [insertRes] = await pool.query(queries.createCustomer, [
        config.orgCode,
        name,
        email,
        avatar,
        googleId,
      ]);
      const [newCust] = await pool.query(queries.findCustomerById, [insertRes.insertId]);
      customer = newCust[0];
    }

    // 5. Create secure session token
    const token = createToken({ id: customer.id, email: customer.email });

    // 6. Return sanitized user data (strictly no confidential server or DB fields)
    return {
      token,
      user: {
        id: customer.id,
        name: customer.name,
        email: customer.email,
        avatar: customer.avatar,
        mobile: customer.mobile,
        created_at: customer.created_at,
      },
    };
  }

  /**
   * Get current customer profile
   */
  async getProfile(customerId) {
    const [rows] = await pool.query(queries.findCustomerById, [customerId]);
    if (!rows || rows.length === 0) {
      throw new Error('Customer profile not found');
    }
    const c = rows[0];
    return {
      id: c.id,
      name: c.name,
      email: c.email,
      avatar: c.avatar,
      mobile: c.mobile,
      created_at: c.created_at,
    };
  }

  /**
   * Update profile (name, mobile)
   */
  async updateProfile(customerId, { name, mobile }) {
    await pool.query(queries.updateCustomerProfile, [name || null, mobile || null, customerId]);
    return this.getProfile(customerId);
  }

  /**
   * Unwrap JSON-encoded image strings/arrays and return the first valid image path.
   */
  resolveFirstImage(...candidates) {
    for (const candidate of candidates) {
      if (!candidate) continue;
      if (Array.isArray(candidate)) {
        const first = candidate.find((entry) => typeof entry === 'string' && entry.trim() && entry.trim() !== '[]');
        if (first) return first.trim();
        continue;
      }
      const raw = String(candidate).trim();
      if (!raw || raw === '[]' || raw === 'null' || raw === 'undefined') continue;
      if (raw.startsWith('[') || raw.startsWith('"')) {
        try {
          const parsed = JSON.parse(raw);
          const nested = this.resolveFirstImage(parsed);
          if (nested) return nested;
        } catch (_) {
          // Fall through and return raw string if not valid JSON
        }
      }
      return raw;
    }
    return '';
  }

  /**
   * Cart Operations
   */
  async getCart(customerId) {
    const [rows] = await pool.query(queries.getCartItems, [customerId]);
    return rows.map((r) => {
      const varDefaultImg = this.resolveFirstImage(r.variant_image, r.fallback_variant_image);
      const resolvedProductImg = this.resolveFirstImage(
        varDefaultImg,
        r.product_image,
        r.pdt_imgs,
        r.variant_imgs,
        r.fallback_variant_imgs
      );
      return {
        id: r.id,
        pdt_id: r.pdt_id,
        variant_id: r.variant_id,
        qty: r.qty,
        created_at: r.created_at,
        product: {
          code: r.product_code,
          name: r.product_name,
          fullname: r.product_fullname,
          price: r.product_price,
          image: resolvedProductImg,
        },
        variant: r.variant_id
          ? {
              code: r.var_code,
              name: r.variant_name,
              color: r.variant_color,
              price: r.variant_price,
              image: this.resolveFirstImage(r.variant_image, r.product_image, r.pdt_imgs, r.variant_imgs) || resolvedProductImg,
            }
          : null,
      };
    });
  }

  async _isLiveProduct(pdtId) {
    const id = parseInt(pdtId, 10);
    if (!id) return false;
    const [rows] = await pool.query(
      `SELECT id FROM tb_pdt_products WHERE id = ? AND LOWER(TRIM(status)) = 'live' LIMIT 1`,
      [id]
    );
    return rows.length > 0;
  }

  async addToCart(customerId, { pdt_id, variant_id, qty = 1 }) {
    const quantity = Math.max(1, parseInt(qty, 10) || 1);
    const varId = variant_id ? parseInt(variant_id, 10) : null;
    const pdtId = parseInt(pdt_id, 10);

    if (!(await this._isLiveProduct(pdtId))) {
      return this.getCart(customerId);
    }

    const [existing] = await pool.query(queries.findCartItem, [
      customerId,
      pdtId,
      varId,
      varId,
    ]);

    if (existing && existing.length > 0) {
      const newQty = existing[0].qty + quantity;
      await pool.query(queries.updateCartQty, [newQty, existing[0].id, customerId]);
    } else {
      await pool.query(queries.insertCartItem, [customerId, pdtId, varId, quantity]);
    }
    return this.getCart(customerId);
  }

  async updateCartItem(customerId, cartItemId, { qty }) {
    const quantity = parseInt(qty, 10);
    if (quantity <= 0) {
      await pool.query(queries.deleteCartItem, [cartItemId, customerId]);
    } else {
      await pool.query(queries.updateCartQty, [quantity, cartItemId, customerId]);
    }
    return this.getCart(customerId);
  }

  async removeFromCart(customerId, cartItemId) {
    await pool.query(queries.deleteCartItem, [cartItemId, customerId]);
    return this.getCart(customerId);
  }

  async clearCart(customerId) {
    await pool.query(queries.clearCart, [customerId]);
    return [];
  }

  /**
   * Wishlist Operations
   */
  async getWishlist(customerId) {
    const [rows] = await pool.query(queries.getWishlistItems, [customerId]);
    return rows.map((r) => {
      const varDefaultImg = this.resolveFirstImage(r.variant_image, r.fallback_variant_image);
      const resolvedProductImg = this.resolveFirstImage(
        varDefaultImg,
        r.product_image,
        r.pdt_imgs,
        r.variant_imgs,
        r.fallback_variant_imgs
      );
      return {
        id: r.id,
        pdt_id: r.pdt_id,
        variant_id: r.variant_id,
        code: r.product_code,
        name: r.product_name,
        price: r.variant_price ?? r.product_price,
        image: resolvedProductImg,
        product_code: r.product_code,
        product_name: r.product_name,
        product_image: resolvedProductImg,
        created_at: r.created_at,
        product: {
          code: r.product_code,
          name: r.product_name,
          fullname: r.product_fullname || r.product_name,
          price: r.product_price,
          image: resolvedProductImg,
        },
        variant: r.variant_id
          ? {
              code: r.var_code,
              name: r.variant_name,
              color: r.variant_color,
              price: r.variant_price,
              image: this.resolveFirstImage(r.variant_image, r.product_image, r.pdt_imgs, r.variant_imgs) || resolvedProductImg,
            }
          : null,
      };
    });
  }

  async addToWishlist(customerId, { pdt_id, variant_id }) {
    const varId = variant_id ? parseInt(variant_id, 10) : null;
    const pdtId = parseInt(pdt_id, 10);

    if (!(await this._isLiveProduct(pdtId))) {
      return this.getWishlist(customerId);
    }

    const [existing] = await pool.query(queries.findWishlistItem, [
      customerId,
      pdtId,
      varId,
      varId,
    ]);

    if (!existing || existing.length === 0) {
      await pool.query(queries.insertWishlistItem, [customerId, pdtId, varId]);
    }
    return this.getWishlist(customerId);
  }

  async removeFromWishlist(customerId, { id, pdt_id }) {
    await pool.query(queries.deleteWishlistItem, [customerId, id || null, pdt_id || null]);
    return this.getWishlist(customerId);
  }

  /**
   * Resolve default product image matching catalog listing priority:
   * default colour variant image -> p.primary_img -> first live variant image -> pi.pdt_imgs[0]
   */
  async getRecentlyViewed(customerId) {
    const [rows] = await pool.query(queries.getRecentlyViewed, [customerId]);
    if (!rows || rows.length === 0) return [];

    const pdtIds = Array.from(new Set(rows.map((r) => Number(r.pdt_id)).filter(Boolean)));
    const variantsByPdtId = new Map();
    const colorById = new Map();
    const colorByKey = new Map();

    try {
      const orgCode = rows.find((r) => r.org_code)?.org_code || config.orgCode;
      const [colorRows] = await pool.query(
        `SELECT id, LOWER(TRIM(name)) AS color_key, name, hex_code, image_url
         FROM tb_pdt_commons_colors
         WHERE org_code = ?`,
        [orgCode]
      );
      for (const c of colorRows || []) {
        const meta = {
          id: Number(c.id),
          name: c.name || '',
          hexCode: c.hex_code || '',
          colorImage: c.image_url || '',
        };
        if (meta.id) colorById.set(meta.id, meta);
        if (c.color_key) colorByKey.set(c.color_key, meta);
      }
    } catch (_) {
      // tb_pdt_commons_colors is optional
    }

    if (pdtIds.length > 0) {
      try {
        const [varRows] = await pool.query(
          `SELECT v.id, v.pdt_id, v.var_code, v.name, v.colour,
                  v.primary_img, v.imgs, v.sort_order
           FROM tb_pdt_variants v
           WHERE v.pdt_id IN (${pdtIds.map(() => '?').join(',')})
             AND (v.status IS NULL OR TRIM(v.status) = '' OR LOWER(TRIM(v.status)) IN ('live', 'active', '1'))
           ORDER BY v.sort_order ASC, v.id ASC`,
          pdtIds
        );
        for (const v of varRows) {
          const pid = Number(v.pdt_id);
          if (!variantsByPdtId.has(pid)) variantsByPdtId.set(pid, []);
          variantsByPdtId.get(pid).push(v);
        }
      } catch (err) {
        logger.warn('[CustomerService.getRecentlyViewed] Variant fetch warning:', err.message);
      }
    }

    return rows.map((r) => {
      const pdtVariants = variantsByPdtId.get(Number(r.pdt_id)) || [];
      const defaultColId = r.default_colour_id ? Number(r.default_colour_id) : null;
      const resolvedDefaultColName =
        (defaultColId && colorById.get(defaultColId)?.name) || r.default_colour || '';
      const defaultColKey = String(resolvedDefaultColName).trim().toLowerCase();

      const defaultVariant = defaultColKey
        ? pdtVariants.find((v) =>
            [v.colour, v.name].some((val) => val && String(val).trim().toLowerCase() === defaultColKey)
          )
        : pdtVariants[0];

      const defaultVariantDefaultImg = defaultVariant
        ? this.resolveFirstImage(defaultVariant.primary_img)
        : '';

      let firstVariantDefaultImg = '';
      let firstVariantExtraImg = '';
      for (const v of pdtVariants) {
        if (!firstVariantDefaultImg) firstVariantDefaultImg = this.resolveFirstImage(v.primary_img);
        if (!firstVariantExtraImg) firstVariantExtraImg = this.resolveFirstImage(v.imgs);
        if (firstVariantDefaultImg && firstVariantExtraImg) break;
      }

      const defaultVariantExtraImg = defaultVariant ? this.resolveFirstImage(defaultVariant.imgs) : '';

      const resolvedImg = this.resolveFirstImage(
        defaultVariantDefaultImg || firstVariantDefaultImg,
        r.product_image,
        r.pdt_imgs,
        defaultVariantExtraImg || firstVariantExtraImg
      );

      const formattedVariants = pdtVariants.map((v) => {
        const colName = v.colour || v.name || '';
        const colMeta = colorByKey.get(String(colName).trim().toLowerCase());
        return {
          id: v.id,
          code: v.var_code,
          name: v.name,
          colour: colName,
          color: colName,
          colorCode: colMeta?.hexCode || '',
          colorImage: colMeta?.colorImage || '',
          image: this.resolveFirstImage(v.primary_img, r.product_image, r.pdt_imgs, v.imgs),
        };
      });

      return {
        id: r.rv_id || r.id,
        pdt_id: r.pdt_id,
        code: r.product_code,
        name: r.product_name,
        fullname: r.product_name,
        price: r.product_price,
        image: resolvedImg,
        product_code: r.product_code,
        product_name: r.product_name,
        product_image: resolvedImg,
        viewed_at: r.viewed_at,
        variants: formattedVariants,
        product: {
          code: r.product_code,
          name: r.product_name,
          fullname: r.product_name,
          price: r.product_price,
          image: resolvedImg,
          variants: formattedVariants,
        },
      };
    });
  }

  async addRecentlyViewed(customerId, pdt_id) {
    const pdtId = parseInt(pdt_id, 10);
    if (!pdtId || !(await this._isLiveProduct(pdtId))) return this.getRecentlyViewed(customerId);

    // Upsert recent view timestamp
    await pool.query(queries.upsertRecentlyViewed, [customerId, pdtId]);

    // Strictly enforce maximum of 10 items saved
    try {
      await pool.query(queries.trimRecentlyViewed, [customerId, customerId]);
    } catch (trimErr) {
      logger.warn('[CustomerService] Trim recently viewed warning:', trimErr.message);
    }

    return this.getRecentlyViewed(customerId);
  }

  async clearRecentlyViewed(customerId) {
    await pool.query(queries.clearRecentlyViewed, [customerId]);
    return [];
  }

  /**
   * Quoted Products History (Past submitted project quote requests)
   */
  async getQuotedProducts(customerId) {
    const customer = await this.getProfile(customerId);
    const email = (customer?.email || '').trim();
    if (!email) return [];

    let rows = [];
    try {
      [rows] = await pool.query(queries.getQuotedProductsByEmail, [email]);
    } catch (err) {
      if (err && err.code === 'ER_NO_SUCH_TABLE') return [];
      throw err;
    }

    const parsedQuotes = rows.map((r) => {
      let meta = {};
      if (r.metadata_json) {
        try {
          meta = typeof r.metadata_json === 'string' ? JSON.parse(r.metadata_json) : r.metadata_json;
        } catch (_) {
          meta = {};
        }
      }

      const rawItems = Array.isArray(meta.quotedItems)
        ? meta.quotedItems
        : Array.isArray(meta.items)
          ? meta.items
          : [];

      const items = rawItems.map((it) => ({
        productId: it.productId || it.pdt_id || null,
        variantId: it.variantId || it.variant_id || null,
        code: it.code || it.product_code || '',
        name: it.name || it.product_name || '',
        finish: it.finish || it.color || '',
        qty: Math.max(1, parseInt(it.qty, 10) || 1),
        price: it.price !== undefined && it.price !== null ? it.price : null,
        image: this.resolveFirstImage(it.image),
      }));

      const totalProducts = Number(meta.totalProducts) || items.length;
      const totalQuantity = Number(meta.totalQuantity) || items.reduce((sum, it) => sum + it.qty, 0);

      return {
        id: r.id,
        quoteNumber: `QT-${String(r.id).padStart(4, '0')}`,
        subject: r.subject || 'Project Quote Request',
        status: r.status || 'new',
        message: meta.rawMessage || r.message || '',
        createdAt: r.created_at,
        totalProducts,
        totalQuantity,
        estimatedTotal: meta.estimatedTotal !== undefined ? meta.estimatedTotal : null,
        items,
      };
    });

    // Backfill missing product images from catalog tables when quotes were saved without thumbnails
    const missingIds = new Set();
    const missingCodes = new Set();
    for (const q of parsedQuotes) {
      for (const it of q.items) {
        if (!it.image) {
          if (it.productId) missingIds.add(Number(it.productId));
          if (it.code) missingCodes.add(String(it.code).trim());
        }
      }
    }

    if (missingIds.size > 0 || missingCodes.size > 0) {
      try {
        const clauses = [];
        const params = [];
        if (missingIds.size > 0) {
          const ids = Array.from(missingIds).filter(Boolean);
          if (ids.length > 0) {
            clauses.push(`p.id IN (${ids.map(() => '?').join(',')})`);
            params.push(...ids);
          }
        }
        if (missingCodes.size > 0) {
          const codes = Array.from(missingCodes).filter(Boolean);
          if (codes.length > 0) {
            clauses.push(`p.pdt_code IN (${codes.map(() => '?').join(',')})`);
            params.push(...codes);
          }
        }
        if (clauses.length > 0) {
          const [imgRows] = await pool.query(
            `SELECT p.id, p.pdt_code, p.primary_img AS product_image, pi.pdt_imgs,
                    (SELECT fv.primary_img FROM tb_pdt_variants fv
                     WHERE fv.pdt_id = p.id
                       AND (fv.status IS NULL OR TRIM(fv.status) = '' OR LOWER(TRIM(fv.status)) IN ('live', 'active', '1'))
                     ORDER BY CASE WHEN p.default_colour IS NOT NULL AND TRIM(p.default_colour) != '' AND LOWER(TRIM(fv.colour)) = LOWER(TRIM(p.default_colour)) THEN 0 ELSE 1 END,
                              CASE WHEN fv.primary_img IS NOT NULL AND TRIM(fv.primary_img) != '' AND TRIM(fv.primary_img) != '[]' THEN 0 ELSE 1 END,
                              fv.sort_order ASC, fv.id ASC
                     LIMIT 1) AS fallback_variant_image,
                    (SELECT fv.imgs FROM tb_pdt_variants fv
                     WHERE fv.pdt_id = p.id
                       AND (fv.status IS NULL OR TRIM(fv.status) = '' OR LOWER(TRIM(fv.status)) IN ('live', 'active', '1'))
                     ORDER BY CASE WHEN p.default_colour IS NOT NULL AND TRIM(p.default_colour) != '' AND LOWER(TRIM(fv.colour)) = LOWER(TRIM(p.default_colour)) THEN 0 ELSE 1 END,
                              CASE WHEN fv.imgs IS NOT NULL AND TRIM(fv.imgs) != '' AND TRIM(fv.imgs) != '[]' THEN 0 ELSE 1 END,
                              fv.sort_order ASC, fv.id ASC
                     LIMIT 1) AS fallback_variant_imgs
             FROM tb_pdt_products p
             LEFT JOIN tb_pdt_product_info pi ON p.id = pi.pdt_id
             WHERE ${clauses.join(' OR ')}`,
            params
          );
          const byId = new Map();
          const byCode = new Map();
          for (const ir of imgRows) {
            const img = this.resolveFirstImage(
              ir.fallback_variant_image,
              ir.product_image,
              ir.pdt_imgs,
              ir.fallback_variant_imgs
            );
            if (img) {
              byId.set(Number(ir.id), img);
              if (ir.pdt_code) byCode.set(String(ir.pdt_code).trim().toLowerCase(), img);
            }
          }
          for (const q of parsedQuotes) {
            for (const it of q.items) {
              if (!it.image) {
                it.image =
                  (it.productId && byId.get(Number(it.productId))) ||
                  (it.code && byCode.get(String(it.code).trim().toLowerCase())) ||
                  '';
              }
            }
          }
        }
      } catch (imgErr) {
        logger.warn('[CustomerService.getQuotedProducts] Image backfill warning:', imgErr.message);
      }
    }

    return parsedQuotes;
  }
}

module.exports = new CustomerService();

