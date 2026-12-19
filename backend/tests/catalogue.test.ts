import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const PIN = { lat: 27.5, lng: 94.5 };
const FORBIDDEN_KEYS =
  /"(lat|lng|phone|sellerUserId|commission\w*|quantity\w*|available|reserved|onHand|strikes\w*)":/;

describe('customer catalogue (real Postgres)', () => {
  let db: ScratchDatabase;
  let app: FastifyInstance;
  let seq = 0;
  const ids: Record<string, string> = {};

  beforeEach(async () => {
    db = await createScratchDatabase(true);
    app = db.registerApp(
      await buildApp({
        pool: db.pool,
        corsOrigin: 'http://localhost:3000',
        otpPepper: 'test-otp-pepper-0123456789abcdef',
        authTokenPepper: 'test-auth-pepper-0123456789abcdef',
        logLevel: 'silent',
      }),
    );
    await db.pool.query(
      `INSERT INTO zones (name, polygon, max_distance_window_m, max_distance_on_demand_m, max_distance_food_m)
       VALUES ('Area', $1::jsonb, 7000, 8000, 4000)`,
      [
        JSON.stringify({
          type: 'Polygon',
          coordinates: [[[94, 27], [95, 27], [95, 28], [94, 28], [94, 27]]],
        }),
      ],
    );
    // Open shop A (at the pin), closed B (about 1.4 km), far F (about 8.7 km),
    // and three shops that must never be public.
    ids.A = await shop('Alpha Store', 0, { open: true });
    ids.B = await shop('Bravo Store', 0.01, { open: false });
    ids.F = await shop('Far Store', 0.06, { open: true });
    ids.pending = await shop('Pending Store', 0, { open: true, status: 'pending_verification' });
    ids.paused = await shop('Paused Store', 0, { open: false, paused: true });
    ids.inactive = await shop('Inactive Store', 0, { open: true, active: false });

    await db.pool.query(
      `INSERT INTO categories (parent_id, name, slug)
       SELECT id, 'Staples', 'staples' FROM categories WHERE slug = 'grocery'`,
    );
    ids.rice = await product(ids.A, 'Basmati Rice', 5000, { stock: 10 });
    ids.biscuit = await product(ids.A, 'Biscuit', 2000, { mrp: 2500, stock: 3 });
    ids.soldOut = await product(ids.A, 'Sold Out Salt', 1000, { stock: 0 });
    ids.untracked = await product(ids.A, 'Untracked Tea', 3000, { stock: 0, track: false });
    ids.dal = await product(ids.A, 'Toor Dal', 9000, { category: 'staples', stock: 5 });
    ids.burger = await product(ids.A, 'Burger', 15000, { category: 'hot-food', stock: 5 });
    ids.pInactive = await product(ids.A, 'Inactive Item', 100, { active: false });
    ids.pOff = await product(ids.A, 'Switched Off', 100, { available: false });
    ids.riceB = await product(ids.B, 'Basmati Rice', 5200, { stock: 10 });
    ids.farItem = await product(ids.F, 'Far Item', 700, { stock: 10 });
    ids.hiddenPending = await product(ids.pending, 'Pending Item', 100);
    ids.hiddenPaused = await product(ids.paused, 'Paused Item', 100);
    ids.hiddenInactive = await product(ids.inactive, 'Inactive Shop Item', 100);
  });

  afterEach(async () => {
    await db.cleanup();
  });

  async function shop(
    name: string,
    latOffset: number,
    o: { open: boolean; status?: string; paused?: boolean; active?: boolean },
  ): Promise<string> {
    const user = await db.pool.query<{ id: string }>(
      'INSERT INTO users (phone) VALUES ($1) RETURNING id',
      [`+9198765${String(30000 + seq++)}`],
    );
    const res = await db.pool.query<{ id: string }>(
      `INSERT INTO shops (seller_user_id, name, phone, address_text, landmark, lat, lng, is_open,
                          is_active, onboarding_status, failure_paused_at, opening_time)
       VALUES ($1, $2, '+919999999999', 'Main road', 'Near temple', $3, $4, $5, $6, $7, $8, '09:00')
       RETURNING id`,
      [
        user.rows[0]!.id,
        name,
        PIN.lat + latOffset,
        PIN.lng,
        o.open,
        o.active ?? true,
        o.status ?? 'approved',
        o.paused ? new Date() : null,
      ],
    );
    return res.rows[0]!.id;
  }

  async function product(
    shopId: string,
    name: string,
    price: number,
    o: {
      mrp?: number;
      stock?: number;
      track?: boolean;
      category?: string;
      active?: boolean;
      available?: boolean;
    } = {},
  ): Promise<string> {
    const res = await db.pool.query<{ id: string }>(
      `INSERT INTO products (shop_id, category_id, name, price_paise, mrp_paise, track_stock,
                             is_active, is_available)
       SELECT $1, id, $2, $3, $4, $5, $6, $7 FROM categories WHERE slug = $8 RETURNING id`,
      [
        shopId,
        name,
        price,
        o.mrp ?? null,
        o.track ?? true,
        o.active ?? true,
        o.available ?? true,
        o.category ?? 'grocery',
      ],
    );
    await db.pool.query('UPDATE inventory SET quantity_available = $2 WHERE product_id = $1', [
      res.rows[0]!.id,
      o.stock ?? 10,
    ]);
    return res.rows[0]!.id;
  }

  const get = (url: string) => app.inject({ method: 'GET', url });
  const pinQuery = `lat=${PIN.lat}&lng=${PIN.lng}`;
  const preview = (items: unknown) =>
    app.inject({ method: 'POST', url: '/catalogue/cart/preview', payload: { items } });

  it('shows a category tree without commission, to a guest', async () => {
    const res = await get('/catalogue/categories');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const grocery = res.json().categories.find((c: { slug: string }) => c.slug === 'grocery');
    expect(grocery.children).toMatchObject([{ slug: 'staples', hotFood: false }]);
    expect(res.body).not.toMatch(FORBIDDEN_KEYS);
    const food = res.json().categories.find((c: { slug: string }) => c.slug === 'hot-food');
    expect(food.hotFood).toBe(true);
  });

  it('lists only approved, active, unpaused shops: open first, nearest first, no private data', async () => {
    const res = await get(`/catalogue/shops?${pinQuery}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.shops.map((s: { name: string }) => s.name)).toEqual([
      'Alpha Store',
      'Far Store',
      'Bravo Store',
    ]);
    expect(body.total).toBe(3);
    expect(body.deliveryArea).toEqual({ inside: true });
    expect(body.shops[0]).toMatchObject({
      isOpen: true,
      landmark: 'Near temple',
      opensAt: '09:00',
      approxDistanceM: 0,
      reach: { window: true, onDemand: true, food: true },
    });
    // Far shop: about 8.7 km by the estimate, beyond both limits. Closed shop is near.
    expect(body.shops[1].reach).toEqual({ window: false, onDemand: false, food: false });
    expect(body.shops[2].approxDistanceM).toBeGreaterThan(1300);
    expect(body.shops[2].approxDistanceM).toBeLessThan(1600);
    expect(res.body).not.toMatch(FORBIDDEN_KEYS);
    expect(res.body).not.toContain('+919999999999');
  });

  it('works without a pin, and flags a pin outside every zone', async () => {
    const none = await get('/catalogue/shops');
    expect(none.json()).toMatchObject({ deliveryArea: null });
    expect(none.json().shops[0]).toMatchObject({ approxDistanceM: null, reach: null });
    const outside = await get('/catalogue/shops?lat=10&lng=10');
    expect(outside.json().deliveryArea).toEqual({ inside: false });
    expect(outside.json().shops[0].reach).toEqual({ window: false, onDemand: false, food: false });
    expect((await get('/catalogue/shops?lat=27.5')).statusCode).toBe(400);
  });

  it('filters shops by category (with sub-categories) and name, and pages results', async () => {
    const [grocery, staples, food] = await Promise.all(
      ['grocery', 'staples', 'hot-food'].map(async (slug) =>
        (await db.pool.query<{ id: string }>('SELECT id FROM categories WHERE slug = $1', [slug]))
          .rows[0]!.id,
      ),
    );
    const names = async (qs: string) =>
      (await get(`/catalogue/shops?${qs}`)).json().shops.map((s: { name: string }) => s.name);
    expect(await names(`categoryId=${food}`)).toEqual(['Alpha Store']);
    expect(await names(`categoryId=${staples}`)).toEqual(['Alpha Store']);
    expect(await names(`categoryId=${grocery}`)).toHaveLength(3);
    expect(await names('q=brav')).toEqual(['Bravo Store']);
    expect(await names('q=%25%25')).toEqual([]);
    const page2 = (await get('/catalogue/shops?limit=2&offset=2')).json();
    expect(page2).toMatchObject({ total: 3, limit: 2, offset: 2 });
    expect(page2.shops).toHaveLength(1);
    expect((await get('/catalogue/shops?limit=51')).statusCode).toBe(400);
  });

  it('shows one shop with its categories, and hides suspended or unknown shops', async () => {
    const res = await get(`/catalogue/shops/${ids.A}?${pinQuery}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().categories.map((c: { name: string }) => c.name)).toEqual([
      'Food & Restaurants',
      'Grocery & Daily Needs',
      'Staples',
    ]);
    for (const hidden of [ids.pending, ids.paused, ids.inactive]) {
      expect((await get(`/catalogue/shops/${hidden}`)).statusCode).toBe(404);
    }
    expect((await get('/catalogue/shops/not-an-id')).statusCode).toBe(400);
  });

  it('hides unavailable products, shows sold-out ones, and never leaks stock numbers', async () => {
    const res = await get(`/catalogue/products?shopId=${ids.A}&sort=name`);
    const names = res.json().products.map((p: { name: string }) => p.name);
    expect(names).toEqual([
      'Basmati Rice',
      'Biscuit',
      'Burger',
      'Sold Out Salt',
      'Toor Dal',
      'Untracked Tea',
    ]);
    const byName = Object.fromEntries(
      res.json().products.map((p: { name: string }) => [p.name, p]),
    );
    expect(byName['Basmati Rice']).toMatchObject({ stock: 'in_stock', canOrder: true });
    expect(byName['Biscuit']).toMatchObject({ stock: 'low', discountPercent: 20, mrpPaise: 2500 });
    expect(byName['Sold Out Salt']).toMatchObject({ stock: 'sold_out', canOrder: false });
    expect(byName['Untracked Tea']).toMatchObject({ stock: 'in_stock', canOrder: true });
    expect(byName['Burger'].hotFood).toBe(true);
    expect(res.body).not.toMatch(FORBIDDEN_KEYS);
  });

  it('keeps the same product from two shops separate and puts closed shops last', async () => {
    const res = await get(`/catalogue/products?q=basmati&${pinQuery}`);
    const items = res.json().products;
    expect(items).toMatchObject([
      { productId: ids.rice, pricePaise: 5000, canOrder: true, shop: { isOpen: true } },
      { productId: ids.riceB, pricePaise: 5200, canOrder: false, shop: { isOpen: false } },
    ]);
    expect(items[1].shop.approxDistanceM).toBeGreaterThan(1300);
  });

  it('filters, sorts and pages products, and treats % as plain text', async () => {
    const list = async (qs: string) =>
      (await get(`/catalogue/products?${qs}`)).json().products.map((p: { name: string }) => p.name);
    expect(await list(`shopId=${ids.A}&sort=price_asc&limit=2`)).toEqual(['Sold Out Salt', 'Biscuit']);
    expect(await list(`shopId=${ids.A}&sort=price_desc&limit=1`)).toEqual(['Burger']);
    expect(await list(`shopId=${ids.A}&inStock=true&sort=name`)).not.toContain('Sold Out Salt');
    expect(await list('q=%25%25')).toEqual([]);
    expect(await list('q=toor')).toEqual(['Toor Dal']);
    const staples = (await db.pool.query<{ id: string }>(
      `SELECT id FROM categories WHERE slug = 'staples'`,
    )).rows[0]!.id;
    expect(await list(`categoryId=${staples}`)).toEqual(['Toor Dal']);
    const first = (await get(`/catalogue/products?shopId=${ids.A}&sort=name&limit=2&offset=0`)).json();
    const second = (await get(`/catalogue/products?shopId=${ids.A}&sort=name&limit=2&offset=2`)).json();
    expect(first.total).toBe(6);
    expect(
      [...first.products, ...second.products].map((p: { productId: string }) => p.productId),
    ).toHaveLength(new Set([...first.products, ...second.products].map((p: { productId: string }) => p.productId)).size);
  });

  it('shows product details and returns 404 for anything not public', async () => {
    expect((await get(`/catalogue/products/${ids.rice}`)).json()).toMatchObject({
      name: 'Basmati Rice',
      shop: { name: 'Alpha Store' },
    });
    for (const hidden of [ids.pInactive, ids.pOff, ids.hiddenPending, ids.hiddenPaused, ids.hiddenInactive]) {
      expect((await get(`/catalogue/products/${hidden}`)).statusCode).toBe(404);
    }
  });

  it('previews a cart with current prices and clear reasons, without counts', async () => {
    const res = await preview([
      { productId: ids.rice, qty: 2 },
      { productId: ids.rice, qty: 11 },
      { productId: ids.soldOut, qty: 1 },
      { productId: ids.riceB, qty: 1 },
      { productId: ids.pInactive, qty: 1 },
      { productId: '00000000-0000-0000-0000-000000000000', qty: 1 },
    ]);
    expect(res.statusCode).toBe(200);
    expect(res.json().lines.map((l: { reason: string | null }) => l.reason)).toEqual([
      null,
      'not_enough_stock',
      'sold_out',
      'shop_closed',
      'unavailable',
      'unavailable',
    ]);
    expect(res.json().itemsTotalPaise).toBe(10000);
    expect(res.body).not.toMatch(FORBIDDEN_KEYS);

    await db.pool.query('UPDATE products SET price_paise = 5500 WHERE id = $1', [ids.rice]);
    const again = await preview([{ productId: ids.rice, qty: 2 }]);
    expect(again.json()).toMatchObject({ itemsTotalPaise: 11000 });
  });

  it('flags hot food from more than one shop, and ignores any client prices', async () => {
    await db.pool.query(`UPDATE shops SET is_open = true WHERE id = $1`, [ids.B]);
    const single = await preview([
      { productId: ids.burger, qty: 1 },
      { productId: ids.rice, qty: 1 },
    ]);
    expect(single.json()).toMatchObject({ hasHotFood: true, issues: [] });
    const mixed = await preview([
      { productId: ids.burger, qty: 1 },
      { productId: ids.riceB, qty: 1 },
    ]);
    expect(mixed.json().issues).toEqual(['hot_food_needs_one_shop']);

    const tampered = await preview([{ productId: ids.rice, qty: 1, pricePaise: 1 }]);
    expect(tampered.statusCode).toBe(400);
    const extra = await app.inject({
      method: 'POST',
      url: '/catalogue/cart/preview',
      payload: { items: [{ productId: ids.rice, qty: 1 }], total: 1 },
    });
    expect(extra.statusCode).toBe(400);
    expect((await preview([])).statusCode).toBe(400);
    expect((await preview([{ productId: ids.rice, qty: 100 }])).statusCode).toBe(200);
  });
});
