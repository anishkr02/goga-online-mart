import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { priceBreakdown } from '../src/services/products.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const PEPPER = 'test-auth-pepper-0123456789abcdef';

describe('seller products, stock and price preview (real Postgres)', () => {
  let db: ScratchDatabase;
  let app: FastifyInstance;
  let seq = 0;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
    app = db.registerApp(
      await buildApp({
        pool: db.pool,
        corsOrigin: 'http://localhost:3000',
        otpPepper: 'test-otp-pepper-0123456789abcdef',
        authTokenPepper: PEPPER,
        logLevel: 'silent',
      }),
    );
  });

  afterEach(async () => {
    await db.cleanup();
  });

  async function user() {
    const phone = `+9198766${String(20000 + seq++)}`;
    const res = await db.pool.query<{ id: string }>(
      'INSERT INTO users (phone) VALUES ($1) RETURNING id',
      [phone],
    );
    const token = generateOpaqueToken();
    await db.pool.query(
      `INSERT INTO device_sessions (user_id, device_id_hash, refresh_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 day')`,
      [res.rows[0]!.id, phone, hmacSha256Hex(PEPPER, token)],
    );
    return { id: res.rows[0]!.id, token };
  }

  function call(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    url: string,
    token: string | null,
    payload?: object,
  ) {
    return app.inject({
      method,
      url,
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
      ...(payload ? { payload } : {}),
    });
  }

  /** A seller with an approved shop (set directly: approval itself is tested elsewhere). */
  async function approvedSeller(approved = true) {
    const seller = await user();
    const apply = await call('POST', '/seller/apply', seller.token, {
      name: 'Ram Store',
      addressText: 'Main market road',
      lat: 27.5,
      lng: 94.5,
    });
    expect(apply.statusCode).toBe(201);
    const shopId = apply.json<{ shopId: string }>().shopId;
    if (approved) {
      await db.pool.query(`UPDATE shops SET onboarding_status = 'approved' WHERE id = $1`, [shopId]);
    }
    return { ...seller, shopId };
  }

  async function category(slug: string) {
    const res = await db.pool.query<{ id: string }>('SELECT id FROM categories WHERE slug = $1', [
      slug,
    ]);
    return res.rows[0]!.id;
  }

  async function addProduct(token: string, slug: string, extra: object = {}) {
    const res = await call('POST', '/seller/products', token, {
      categoryId: await category(slug),
      name: 'Test item',
      pricePaise: 100000,
      mrpPaise: 120000,
      ...extra,
    });
    expect(res.statusCode).toBe(201);
    return res.json();
  }

  it('allows drafts but requires weight on publication and prevents removal while active', async () => {
    const seller = await approvedSeller();
    const body = {categoryId: await category('grocery'),name:'Rice bag',pricePaise:30000};
    const create = (extra:object) => call('POST','/seller/products',seller.token,{...body,...extra});
    expect((await create({})).statusCode).toBe(400);
    expect((await create({packedWeightG:0})).statusCode).toBe(400);
    const draft = await create({isActive:false});
    expect(draft.statusCode).toBe(201);
    const patch = (changes:object) => call('PATCH','/seller/products/'+draft.json().productId,seller.token,changes);
    expect((await patch({isActive:true})).statusCode).toBe(400);
    expect((await patch({isActive:true,packedWeightG:5100})).json()).toMatchObject({
      packedWeightG:5100,deliveryClass:'weight_based',
    });
    expect((await patch({packedWeightG:null})).statusCode).toBe(400);
    await db.pool.query("UPDATE categories SET delivery_class='special' WHERE slug='grocery'");
    expect((await create({packedWeightG:300})).statusCode).toBe(400);
    expect((await create({packedWeightG:300,handling:'fragile'})).statusCode).toBe(201);
  });

  it('shows commission and what the seller receives, per category (fixed numbers)', async () => {
    const seller = await approvedSeller();
    const fashion = await addProduct(seller.token, 'fashion');
    expect(fashion).toMatchObject({
      commissionBp: 800,
      commissionPaise: 8000,
      sellerReceivesPaise: 92000,
    });
    const pharmacy = await addProduct(seller.token, 'pharmacy', { pricePaise: 10000, mrpPaise: 11000 });
    expect(pharmacy).toMatchObject({ commissionBp: 500, commissionPaise: 500, sellerReceivesPaise: 9500 });
    // Beauty: 0% only when price equals MRP, otherwise 3%.
    const atMrp = await addProduct(seller.token, 'beauty', { pricePaise: 20000, mrpPaise: 20000 });
    expect(atMrp).toMatchObject({ commissionBp: 0, commissionPaise: 0, sellerReceivesPaise: 20000 });
    const below = await addProduct(seller.token, 'beauty', { pricePaise: 20000, mrpPaise: 25000 });
    expect(below).toMatchObject({ commissionBp: 300, commissionPaise: 600, sellerReceivesPaise: 19400 });
    // Rounded down per unit: 333 paise at 8% = 26.64 -> 26.
    const odd = await addProduct(seller.token, 'fashion', { pricePaise: 333, mrpPaise: 333 });
    expect(odd).toMatchObject({ commissionPaise: 26, sellerReceivesPaise: 307 });

    const list = await call('GET', '/seller/products', seller.token);
    expect(list.json().total).toBe(5);
    expect(list.json().products[0]).toMatchObject({ commissionPaise: 8000, sellerReceivesPaise: 92000 });
  });

  it('previews before saving and agrees with an independent formula on a grid', async () => {
    const seller = await approvedSeller();
    const cats = await db.pool.query<{ id: string; commission_bp: number; commission_zero_at_mrp: boolean }>(
      'SELECT id, commission_bp, commission_zero_at_mrp FROM categories',
    );
    expect(cats.rows.length).toBe(10);
    const expectedFor = (cat: (typeof cats.rows)[number], price: number, mrp: number | undefined) => {
      const bp = cat.commission_zero_at_mrp && mrp === price ? 0 : cat.commission_bp;
      const commission = Number((BigInt(price) * BigInt(bp)) / 10_000n);
      return { commissionBp: bp, commissionPaise: commission, sellerReceivesPaise: price - commission };
    };
    let checked = 0;
    // The shared function, all categories, many prices (no HTTP, so no rate limit).
    for (const cat of cats.rows) {
      for (const price of [1, 99, 333, 1000, 12345, 99999, 250000]) {
        for (const mrp of [undefined, price, price + 500]) {
          expect(priceBreakdown(cat, price, mrp ?? null)).toEqual(expectedFor(cat, price, mrp));
          checked++;
        }
      }
    }
    expect(checked).toBe(210);
    // The real endpoint, every category, at MRP and below MRP.
    for (const cat of cats.rows) {
      for (const mrp of [12345, 15000]) {
        const res = await call('POST', '/seller/products/preview-price', seller.token, {
          categoryId: cat.id,
          pricePaise: 12345,
          mrpPaise: mrp,
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject(expectedFor(cat, 12345, mrp));
      }
    }
    expect(
      (await call('POST', '/seller/products/preview-price', seller.token, {
        categoryId: await category('fashion'),
        pricePaise: 5000,
        mrpPaise: 4000,
      })).statusCode,
    ).toBe(400);
    expect((await db.pool.query('SELECT 1 FROM products')).rowCount).toBe(0);
  });

  it('never lets the price go above MRP, on create or update', async () => {
    const seller = await approvedSeller();
    const bad = await call('POST', '/seller/products', seller.token, {
      categoryId: await category('fashion'),
      name: 'Shirt',
      pricePaise: 5000,
      mrpPaise: 4000,
    });
    expect(bad.statusCode).toBe(400);
    const product = await addProduct(seller.token, 'fashion', { pricePaise: 5000, mrpPaise: 6000 });
    const id = product.productId;
    expect((await call('PATCH', `/seller/products/${id}`, seller.token, { pricePaise: 6001 })).statusCode).toBe(400);
    expect((await call('PATCH', `/seller/products/${id}`, seller.token, { mrpPaise: 4999 })).statusCode).toBe(400);
    const ok = await call('PATCH', `/seller/products/${id}`, seller.token, { pricePaise: 6000 });
    expect(ok.json()).toMatchObject({ pricePaise: 6000, commissionPaise: 480, sellerReceivesPaise: 5520 });
    const after = await db.pool.query('SELECT price_paise FROM products WHERE id = $1', [id]);
    expect(after.rows[0].price_paise).toBe('6000');
  });

  it('refuses fields a seller must not control', async () => {
    const seller = await approvedSeller();
    const product = await addProduct(seller.token, 'fashion');
    const id = product.productId;
    const other = await category('grocery');
    for (const body of [
      { categoryId: other },
      { isPerishable: false },
      { commissionBp: 0 },
      { shopId: seller.shopId },
      {},
    ]) {
      expect((await call('PATCH', `/seller/products/${id}`, seller.token, body)).statusCode).toBe(400);
    }
    expect(
      (await call('POST', '/seller/products', seller.token, {
        categoryId: other,
        name: 'Rice',
        pricePaise: 100,
        isPerishable: false,
      })).statusCode,
    ).toBe(400);
    const row = await db.pool.query('SELECT category_id FROM products WHERE id = $1', [id]);
    expect(row.rows[0].category_id).toBe(await category('fashion'));
  });

  it('keeps one shop out of another, and non-members out of everything', async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    const productA = await addProduct(a.token, 'fashion');
    const id = productA.productId;
    expect((await call('GET', '/seller/products', b.token)).json().total).toBe(0);
    expect((await call('GET', `/seller/products/${id}`, b.token)).statusCode).toBe(404);
    expect((await call('PATCH', `/seller/products/${id}`, b.token, { name: 'Hacked' })).statusCode).toBe(404);
    expect((await call('PUT', `/seller/products/${id}/stock`, b.token, { onHand: 99 })).statusCode).toBe(404);
    expect((await call('GET', `/seller/products/${id}/stock-history`, b.token)).statusCode).toBe(404);
    const row = await db.pool.query('SELECT name FROM products WHERE id = $1', [id]);
    expect(row.rows[0].name).toBe('Test item');
    // The other shop's stock call changed nothing: no new stock, no movement.
    const inv = await db.pool.query('SELECT quantity_available FROM inventory WHERE product_id = $1', [id]);
    expect(inv.rows[0].quantity_available).toBe(0);
    expect((await db.pool.query('SELECT 1 FROM inventory_movements')).rowCount).toBe(0);

    const stranger = await user();
    expect((await call('GET', '/seller/products', stranger.token)).statusCode).toBe(404);
    expect((await call('GET', '/seller/products', null)).statusCode).toBe(401);

    // Staff cannot manage products.
    const staff = await user();
    await db.pool.query(
      `INSERT INTO shop_members (shop_id, user_id, member_role) VALUES ($1, $2, 'staff')`,
      [a.shopId, staff.id],
    );
    expect((await call('GET', '/seller/products', staff.token)).statusCode).toBe(404);
  });

  it('needs an approved shop to add or change products', async () => {
    const seller = await approvedSeller(false);
    const res = await call('POST', '/seller/products', seller.token, {
      categoryId: await category('fashion'),
      name: 'Shirt',
      pricePaise: 1000,
    });
    expect(res.statusCode).toBe(409);
    expect((await call('GET', '/seller/products', seller.token)).statusCode).toBe(200);
    const preview = await call('POST', '/seller/products/preview-price', seller.token, {
      categoryId: await category('fashion'),
      pricePaise: 1000,
    });
    expect(preview.json()).toMatchObject({ commissionPaise: 80 });
  });

  it('sets stock as units on hand, keeps reserved units, and records every change', async () => {
    const seller = await approvedSeller();
    const product = await addProduct(seller.token, 'fashion', { quantity: 10 });
    const id = product.productId;
    expect(product.stock).toMatchObject({ onHand: 10, available: 10, reserved: 0, isLow: false });

    // Pretend an open order holds 3 units.
    await db.pool.query('UPDATE inventory SET quantity_available = 7, quantity_reserved = 3 WHERE product_id = $1', [id]);
    const tooLow = await call('PUT', `/seller/products/${id}/stock`, seller.token, { onHand: 2 });
    expect(tooLow.statusCode).toBe(409);
    expect((await call('PUT', `/seller/products/${id}/stock`, seller.token, { onHand: -1 })).statusCode).toBe(400);
    expect((await call('PUT', `/seller/products/${id}/stock`, seller.token, { onHand: 1.5 })).statusCode).toBe(400);

    const lowered = await call('PUT', `/seller/products/${id}/stock`, seller.token, {
      onHand: 5,
      lowStockThreshold: 2,
      note: 'Counted shelf',
    });
    expect(lowered.json().stock).toEqual({ onHand: 5, available: 2, reserved: 3, lowStockThreshold: 2, isLow: true });
    // Same number again: no new movement.
    await call('PUT', `/seller/products/${id}/stock`, seller.token, { onHand: 5 });

    const history = await call('GET', `/seller/products/${id}/stock-history`, seller.token);
    expect(history.json().movements).toMatchObject([
      { type: 'adjust', availableDelta: -5, availableAfter: 2, reservedAfter: 3, note: 'Counted shelf' },
      { type: 'adjust', availableDelta: 10, availableAfter: 10, note: 'Initial stock' },
    ]);
    const inv = await db.pool.query('SELECT quantity_available, quantity_reserved FROM inventory WHERE product_id = $1', [id]);
    expect(inv.rows[0]).toEqual({ quantity_available: 2, quantity_reserved: 3 });
  });

  it('rejects a duplicate SKU in one shop (any letter case) but allows it in another', async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    await addProduct(a.token, 'fashion', { sku: 'SHIRT-01' });
    const dup = await call('POST', '/seller/products', a.token, {
      categoryId: await category('fashion'),
      name: 'Other',
      pricePaise: 100,
      sku: 'shirt-01',
    });
    expect(dup.statusCode).toBe(409);
    await addProduct(b.token, 'fashion', { sku: 'SHIRT-01' });
    expect((await db.pool.query('SELECT 1 FROM products')).rowCount).toBe(2);
  });

  it('audits changes with the old and new values, and rolls back a failed create', async () => {
    const seller = await approvedSeller();
    const product = await addProduct(seller.token, 'fashion', { pricePaise: 5000, mrpPaise: 6000 });
    await call('PATCH', `/seller/products/${product.productId}`, seller.token, { pricePaise: 5500, isAvailable: false });
    const audit = await db.pool.query('SELECT actor_id, action, before_data, after_data FROM audit_logs');
    expect(audit.rows).toEqual([
      {
        actor_id: seller.id,
        action: 'product_updated',
        before_data: { pricePaise: 5000, isAvailable: true },
        after_data: { pricePaise: 5500, isAvailable: false },
      },
    ]);
    // A failed create (duplicate SKU) leaves no half-made product, stock row or movement.
    await call('PATCH', `/seller/products/${product.productId}`, seller.token, { sku: 'A1' });
    const before = await db.pool.query('SELECT (SELECT count(*) FROM products)::int p, (SELECT count(*) FROM inventory)::int i, (SELECT count(*) FROM inventory_movements)::int m');
    const dup = await call('POST', '/seller/products', seller.token, {
      categoryId: await category('fashion'),
      name: 'Dup',
      pricePaise: 100,
      sku: 'a1',
      quantity: 5,
    });
    expect(dup.statusCode).toBe(409);
    const after = await db.pool.query('SELECT (SELECT count(*) FROM products)::int p, (SELECT count(*) FROM inventory)::int i, (SELECT count(*) FROM inventory_movements)::int m');
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it('lists categories with commission rules and refuses bad new-column values in the database', async () => {
    const seller = await approvedSeller();
    const cats = await call('GET', '/seller/categories', seller.token);
    expect(cats.json().categories).toHaveLength(10);
    const beauty = cats.json().categories.find((c: { slug: string }) => c.slug === 'beauty');
    expect(beauty).toMatchObject({ commissionBp: 300, commissionZeroAtMrp: true });
    const product = await addProduct(seller.token, 'fashion');
    await expect(
      db.pool.query(`UPDATE products SET image_url = 'http://insecure.example/x.png' WHERE id = $1`, [product.productId]),
    ).rejects.toThrow();
    await expect(
      db.pool.query(`UPDATE products SET sku = '' WHERE id = $1`, [product.productId]),
    ).rejects.toThrow();
    expect(
      (await call('POST', '/seller/products', seller.token, {
        categoryId: await category('fashion'),
        name: 'Pic',
        pricePaise: 100,
        imageUrl: 'http://insecure.example/x.png',
      })).statusCode,
    ).toBe(400);
  });
});
