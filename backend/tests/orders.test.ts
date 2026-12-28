import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const PEPPER = 'test-auth-pepper-0123456789abcdef';
const POINT = { lat: 27.5, lng: 94.5 };
const POLYGON = JSON.stringify({
  type: 'Polygon',
  coordinates: [
    [
      [94, 27],
      [95, 27],
      [95, 28],
      [94, 28],
      [94, 27],
    ],
  ],
});

describe('place order (real Postgres)', () => {
  let db: ScratchDatabase;
  let app: FastifyInstance;
  let nowMs: number;
  let seq = 0;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
    nowMs = Date.now();
    await db.pool.query(
      `INSERT INTO zones (name, polygon, is_town_core, max_distance_window_m, max_distance_on_demand_m)
       VALUES ('Area', $1::jsonb, false, 7000, 8000)`,
      [POLYGON],
    );
    app = db.registerApp(
      await buildApp({
        pool: db.pool,
        corsOrigin: 'http://localhost:3000',
        otpPepper: 'test-otp-pepper-0123456789abcdef',
        authTokenPepper: PEPPER,
        logLevel: 'silent',
        nowFn: () => nowMs,
      }),
    );
  });

  afterEach(async () => {
    await db.cleanup();
  });

  async function user() {
    const phone = `+9198765${String(10000 + seq++)}`;
    const res = await db.pool.query<{ id: string }>(
      'INSERT INTO users (phone) VALUES ($1) RETURNING id',
      [phone],
    );
    const token = generateOpaqueToken();
    await db.pool.query(
      `INSERT INTO device_sessions (user_id, device_id_hash, refresh_hash, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [res.rows[0]!.id, phone, hmacSha256Hex(PEPPER, token), new Date(nowMs + 86_400_000)],
    );
    return { id: res.rows[0]!.id, token };
  }

  it('only returns bookable windows, including the exact cutoff minute', async () => {
    const { token } = await user();
    const url = '/delivery/windows';
    expect((await app.inject({ url })).statusCode).toBe(401);
    const list = async () => (await app.inject({ url, headers: { authorization: 'Bearer ' + token } })).json().slots;
    nowMs = Date.parse('2026-12-16T07:00:00+05:30');
    const slots = await list();
    expect(slots[0]).toEqual({ slotStart: '2026-12-16T02:30:00.000Z', slotEnd: '2026-12-16T04:30:00.000Z' });
    expect(Date.parse(slots.at(-1).slotStart)).toBeLessThanOrEqual(nowMs + 2 * 86400000);
    nowMs++;
    expect((await list())[0].slotStart).toBe(slots[1].slotStart);
  });

  async function shop() {
    const seller = await user();
    const res = await db.pool.query<{ id: string }>(
      `INSERT INTO shops (seller_user_id, name, address_text, lat, lng, is_open, onboarding_status)
       VALUES ($1, 'Shop', 'Test', $2, $3, true, 'approved') RETURNING id`,
      [seller.id, POINT.lat, POINT.lng],
    );
    return { id: res.rows[0]!.id, seller };
  }

  async function product(
    shopId: string,
    { price = 30000, mrp = null as number | null, category = 'pharmacy', stock = 10 } = {},
  ) {
    const res = await db.pool.query<{ id: string }>(
      `INSERT INTO products (shop_id, category_id, name, price_paise, mrp_paise)
       SELECT $1, id, 'Item', $3, $4 FROM categories WHERE slug = $2 RETURNING id`,
      [shopId, category, price, mrp],
    );
    await db.pool.query('UPDATE inventory SET quantity_available = $2 WHERE product_id = $1', [
      res.rows[0]!.id,
      stock,
    ]);
    return res.rows[0]!.id;
  }

  type Items = { productId: string; qty: number }[];

  async function quote(token: string, items: Items, mode = 'on_demand') {
    const res = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${token}` },
      payload: { mode, deliveryLat: POINT.lat, deliveryLng: POINT.lng, items },
    });
    expect(res.statusCode).toBe(200);
    return res.json<{ quoteId: string; totalPayablePaise: number }>();
  }

  function order(
    token: string,
    quoteId: string,
    items: Items,
    { key = 'key-00000001', extra = {} as Record<string, unknown> } = {},
  ) {
    return app.inject({
      method: 'POST',
      url: '/orders',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': key },
      payload: {
        quoteId,
        deliveryAddressText: 'Near the market',
        deliveryLat: POINT.lat,
        deliveryLng: POINT.lng,
        items,
        ...extra,
      },
    });
  }

  async function count(table: string): Promise<number> {
    const res = await db.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
    return res.rows[0]!.n;
  }

  async function stockOf(productId: string) {
    const res = await db.pool.query(
      'SELECT quantity_available AS a, quantity_reserved AS r FROM inventory WHERE product_id = $1',
      [productId],
    );
    return res.rows[0];
  }

  it('snapshots estimates and rejects changed packed weights before reserving stock', async () => {
    const {token} = await user();
    const id = await product((await shop()).id, {category:'books',stock:110});
    const items = [{productId:id,qty:100}];
    const first = await quote(token,items);
    expect(first).toMatchObject({load:{totalGrams:50000,vehicles:['tum_tum'],trips:1}});
    await db.pool.query('UPDATE products SET packed_weight_g=130 WHERE id=$1',[id]);
    expect((await order(token,first.quoteId,items)).statusCode).toBe(409);
    expect((await stockOf(id)).r).toBe(0);
    const second = await quote(token,items);
    expect((await order(token,second.quoteId,items)).statusCode).toBe(201);
    expect((await db.pool.query('SELECT load_snapshot FROM orders')).rows[0].load_snapshot)
      .toMatchObject({totalGrams:13000,lines:[{estimated:false,grams:130}]});
  });

  it('quotes extra trips but never collects money for an unsupported split or special load', async () => {
    const {token} = await user();
    const id = await product((await shop()).id,{stock:10});
    const items = [{productId:id,qty:2}];
    await db.pool.query('UPDATE products SET packed_weight_g=35000 WHERE id=$1',[id]);
    const split = await quote(token,items);
    expect(split).toMatchObject({load:{trips:2,checkoutAllowed:false},additionalTripFeePaise:expect.any(Number)});
    expect((await order(token,split.quoteId,items)).statusCode).toBe(422);
    await db.pool.query("UPDATE products SET handling='long_load', packed_weight_g=300 WHERE id=$1",[id]);
    const special = await quote(token,items);
    expect(special).toMatchObject({load:{status:'manual_review',vehicles:[],checkoutAllowed:false}});
    expect((await order(token,special.quoteId,items)).statusCode).toBe(422);
    expect(await count('orders')).toBe(0);
    expect((await stockOf(id)).r).toBe(0);
  });

  it('saves the money snapshot, commission and stock reservation', async () => {
    const customer = await user();
    const s = await shop();
    const p = await product(s.id);
    const items = [{ productId: p, qty: 1 }];
    const q = await quote(customer.token, items);
    const res = await order(customer.token, q.quoteId, items);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      status: 'pending_payment',
      paymentStatus: 'unpaid',
      totalPayablePaise: q.totalPayablePaise,
    });
    const so = await db.pool.query(
      'SELECT items_total_paise, commission_paise, seller_payable_paise FROM shop_orders',
    );
    // pharmacy 5% of 30,000 = 1,500
    expect(so.rows).toEqual([
      { items_total_paise: '30000', commission_paise: '1500', seller_payable_paise: '28500' },
    ]);
    expect(await stockOf(p)).toEqual({ a: 9, r: 1 });
    expect(await count('inventory_movements')).toBe(1);
  });

  it('splits by shop, merges repeated products, rounds commission down, 0% beauty at MRP', async () => {
    const customer = await user();
    const s1 = await shop();
    const s2 = await shop();
    const p1 = await product(s1.id, { price: 999 });
    const p2 = await product(s2.id, { price: 5000, mrp: 5000, category: 'beauty' });
    const items = [
      { productId: p1, qty: 1 },
      { productId: p2, qty: 1 },
      { productId: p1, qty: 2 },
    ];
    const q = await quote(customer.token, items);
    expect((await order(customer.token, q.quoteId, items)).statusCode).toBe(201);
    const rows = await db.pool.query(
      `SELECT so.shop_id, i.qty, i.commission_paise, i.commission_bp
       FROM order_items i JOIN shop_orders so ON so.id = i.shop_order_id ORDER BY i.qty DESC`,
    );
    // floor(2,997 * 5%) = 149
    expect(rows.rows).toEqual([
      { shop_id: s1.id, qty: 3, commission_paise: '149', commission_bp: 500 },
      { shop_id: s2.id, qty: 1, commission_paise: '0', commission_bp: 0 },
    ]);
    expect(await stockOf(p1)).toEqual({ a: 7, r: 3 });
  });

  it('reserves three units across six competing checkouts and replays winners exactly once', async () => {
    const p = await product((await shop()).id, { stock: 3 });
    const items = [{ productId: p, qty: 1 }];
    const buyers = await Promise.all(Array.from({ length: 6 }, async () => {
      const { token } = await user();
      const { quoteId } = await quote(token, items);
      return () => order(token, quoteId, items);
    }));
    const results = await Promise.all(buyers.map(buy => buy()));
    expect(results.map(r => r.statusCode).sort()).toEqual([201,201,201,409,409,409]);
    for (const [i, result] of results.entries()) {
      if (result.statusCode === 201) expect((await buyers[i]!()).json()).toEqual(result.json());
    }
    expect(await count('orders')).toBe(3);
    expect(await count('shop_orders')).toBe(3);
    expect(await stockOf(p)).toEqual({ a: 0, r: 3 });
  });

  it('creates only one order on a double tap', async () => {
    const customer = await user();
    const p = await product((await shop()).id);
    const items = [{ productId: p, qty: 1 }];
    const q = await quote(customer.token, items);
    const [a, b] = await Promise.all([
      order(customer.token, q.quoteId, items),
      order(customer.token, q.quoteId, items),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    expect(a.json()).toEqual(b.json());
    expect(await count('orders')).toBe(1);
    expect(await stockOf(p)).toEqual({ a: 9, r: 1 });
    const again = await order(customer.token, q.quoteId, items, { key: 'key-00000002' });
    expect(again.statusCode).toBe(409);
  });

  it('gives the last item to only one of two customers and leaves nothing half-saved', async () => {
    const c1 = await user();
    const c2 = await user();
    const s = await shop();
    const plenty = await product(s.id);
    const last = await product(s.id, { stock: 1 });
    const items = [
      { productId: plenty, qty: 1 },
      { productId: last, qty: 1 },
    ];
    const q1 = await quote(c1.token, items);
    const q2 = await quote(c2.token, items);
    const results = await Promise.all([
      order(c1.token, q1.quoteId, items),
      order(c2.token, q2.quoteId, items),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await count('orders')).toBe(1);
    expect(await count('shop_orders')).toBe(1);
    expect(await stockOf(plenty)).toEqual({ a: 9, r: 1 });
    expect(await stockOf(last)).toEqual({ a: 0, r: 1 });
  });

  it('refuses when a price changed after the quote', async () => {
    const customer = await user();
    const p = await product((await shop()).id);
    const items = [{ productId: p, qty: 1 }];
    const q = await quote(customer.token, items);
    await db.pool.query('UPDATE products SET price_paise = 30001 WHERE id = $1', [p]);
    const res = await order(customer.token, q.quoteId, items);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'Prices changed, please review' });
    expect(await count('orders')).toBe(0);
    expect(await stockOf(p)).toEqual({ a: 10, r: 0 });
  });

  it("refuses a changed cart, another person's quote and an expired quote", async () => {
    const customer = await user();
    const other = await user();
    const p = await product((await shop()).id);
    const items = [{ productId: p, qty: 1 }];
    const q = await quote(customer.token, items);
    const changed = await order(customer.token, q.quoteId, [{ productId: p, qty: 2 }]);
    expect(changed.statusCode).toBe(409);
    expect((await order(other.token, q.quoteId, items)).statusCode).toBe(404);
    nowMs += 600_000;
    expect((await order(customer.token, q.quoteId, items)).statusCode).toBe(409);
    expect(await count('orders')).toBe(0);
  });

  it('blocks closed or unapproved shops and shop owners', async () => {
    const customer = await user();
    const s = await shop();
    const p = await product(s.id);
    const items = [{ productId: p, qty: 1 }];
    const q = await quote(customer.token, items);
    for (const change of ['is_open = false', "onboarding_status = 'pending_verification'"]) {
      await db.pool.query(`UPDATE shops SET ${change} WHERE id = $1`, [s.id]);
      expect((await order(customer.token, q.quoteId, items)).statusCode).toBe(422);
      await db.pool.query(
        `UPDATE shops SET is_open = true, onboarding_status = 'approved' WHERE id = $1`,
        [s.id],
      );
    }
    await db.pool.query(
      `INSERT INTO shop_members (shop_id, user_id, member_role) VALUES ($1, $2, 'owner')`,
      [s.id, customer.id],
    );
    expect((await order(customer.token, q.quoteId, items)).statusCode).toBe(422);
    expect(await count('orders')).toBe(0);
  });

  it('needs a valid slot for window delivery and skips stock when tracking is off', async () => {
    nowMs = new Date(new Date(nowMs).toISOString().slice(0, 10) + 'T01:30:00Z').getTime();
    const customer = await user();
    const p = await product((await shop()).id, { stock: 0 });
    await db.pool.query('UPDATE products SET track_stock = false WHERE id = $1', [p]);
    const items = [{ productId: p, qty: 1 }];
    const q = await quote(customer.token, items, 'window');
    const slot = (fromH: number, toH: number) => ({
      slotStart: new Date(nowMs + fromH * 3_600_000).toISOString(),
      slotEnd: new Date(nowMs + toH * 3_600_000).toISOString(),
    });
    for (const extra of [{}, slot(-1, 1), slot(1, 4), slot(2, 3), slot(49, 50), slot(3, 2)]) {
      expect((await order(customer.token, q.quoteId, items, { extra })).statusCode).toBe(422);
    }
    const ok = await order(customer.token, q.quoteId, items, { extra: slot(1, 3) });
    expect(ok.statusCode).toBe(201);
    expect(await count('inventory_movements')).toBe(0);
  });

  it('accepts all five configured IST windows and enforces the cutoff', async () => {
    nowMs = Date.parse('2027-01-02T06:30:00+05:30');
    const customer = await user();
    const productId = await product((await shop()).id, { stock: 10 });
    const items = [{ productId, qty: 1 }];
    for (const [start, end] of [
      ['08:00', '10:00'],
      ['10:00', '12:00'],
      ['12:00', '15:30'],
      ['15:30', '18:00'],
      ['18:00', '20:00'],
    ] as const) {
      const q = await quote(customer.token, items, 'window');
      const extra = {
        slotStart: '2027-01-02T' + start + ':00+05:30',
        slotEnd: '2027-01-02T' + end + ':00+05:30',
      };
      expect(
        (await order(customer.token, q.quoteId, items, { extra, key: q.quoteId })).statusCode,
      ).toBe(201);
    }
    nowMs += 31 * 60000;
    const q = await quote(customer.token, items, 'window');
    const extra = { slotStart: '2027-01-02T08:00:00+05:30', slotEnd: '2027-01-02T10:00:00+05:30' };
    expect(
      (await order(customer.token, q.quoteId, items, { extra, key: q.quoteId })).statusCode,
    ).toBe(422);
  });
});
