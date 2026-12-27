import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('checkout GST opt-in', () => {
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
    vi.unstubAllEnvs();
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


  it.each([undefined,'false','true'])('persists the quoted tax with GST_REGISTERED=%s',async flag=>{
    vi.stubEnv('GST_REGISTERED',flag);
    const {token}=await user();
    const items=[{productId:await product((await shop()).id),qty:1}];
    const q=await quote(token,items);
    const result=await order(token,q.quoteId,items);
    expect(result.statusCode,result.body).toBe(201);
    const row=(await db.pool.query('SELECT gst_paise, total_payable_paise, platform_fee_paise, delivery_fee_paise FROM orders')).rows[0];
    const fees=Number(row.platform_fee_paise)+Number(row.delivery_fee_paise);
    const tax=flag==='true'?Math.round(fees*0.18):0;
    expect(q).toMatchObject({gstPaise:tax,totalPayablePaise:30000+fees+tax});
    expect(Number(row.gst_paise)).toBe(tax);
    expect(Number(row.total_payable_paise)).toBe(q.totalPayablePaise);
  });
});
