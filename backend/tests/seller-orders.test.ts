import { adminSession } from './helpers/admin.js';
import { SellerOrders } from '../src/services/seller-orders.js';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { MockGateway } from '../src/services/gateway.js';
import { RefundService } from '../src/services/refunds.js';
import { SettingsService } from '../src/services/settings.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const PEPPER = 'test-auth-pepper-0123456789abcdef';
const POINT = { lat: 27.5, lng: 94.5 };

describe('seller order lifecycle (real Postgres)', () => {
  let db: ScratchDatabase;
  let app: FastifyInstance;
  let gateway: MockGateway;
  let refunds: RefundService;
  let nowMs: number;
  let token: string;
  let productId: string;
  let second: string | undefined;
  let service: SellerOrders;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
    nowMs = Date.now();
    gateway = new MockGateway(generateOpaqueToken());
    await db.pool.query(
      `INSERT INTO zones (name, polygon, max_distance_window_m, max_distance_on_demand_m)
       VALUES ('Area', $1::jsonb, 7000, 8000)`,
      [
        JSON.stringify({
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
        }),
      ],
    );
    const users = await db.pool.query<{ id: string }>(
      `INSERT INTO users (phone) VALUES ('+919876511111'), ('+919876522222') RETURNING id`,
    );
    token = generateOpaqueToken();
    await db.pool.query(
      `INSERT INTO device_sessions (user_id, device_id_hash, refresh_hash, expires_at)
       VALUES ($1, 'd', $2, $3)`,
      [users.rows[0]!.id, hmacSha256Hex(PEPPER, token), new Date(nowMs + 86_400_000)],
    );
    const shop = await db.pool.query<{ id: string }>(
      `INSERT INTO shops (seller_user_id, name, address_text, lat, lng, is_open, onboarding_status)
       VALUES ($1, 'Shop', 'Test', $2, $3, true, 'approved') RETURNING id`,
      [users.rows[1]!.id, POINT.lat, POINT.lng],
    );
    const product = await db.pool.query<{ id: string }>(
      `INSERT INTO products (shop_id, category_id, name, price_paise)
       SELECT $1, id, 'Item', 30000 FROM categories WHERE slug = 'pharmacy' RETURNING id`,
      [shop.rows[0]!.id],
    );
    productId = product.rows[0]!.id;
    await db.pool.query('UPDATE inventory SET quantity_available = 10');
    app = db.registerApp(
      await buildApp({
        pool: db.pool,
        corsOrigin: 'http://localhost:3000',
        otpPepper: 'test-otp-pepper-0123456789abcdef',
        authTokenPepper: PEPPER,
        logLevel: 'silent',
        nowFn: () => nowMs,
        paymentGateway: gateway,
      }),
    );
    refunds = new RefundService(db.pool, gateway, () => nowMs);
    second = undefined;
    service = new SellerOrders(db.pool, new SettingsService(db.pool), refunds, () => nowMs);
  });

  afterEach(async () => {
    await db.cleanup();
  });

  const auth = () => ({ authorization: `Bearer ${token}` });

  async function placeAndStart() {
    const body = {
      deliveryLat: POINT.lat,
      deliveryLng: POINT.lng,
      items: [{ productId, qty: 2 }, ...(second ? [{ productId: second, qty: 1 }] : [])],
    };
    const quote = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: auth(),
      payload: { ...body, mode: 'on_demand' },
    });
    const order = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: { ...auth(), 'idempotency-key': generateOpaqueToken().slice(0, 20) },
      payload: { ...body, quoteId: quote.json().quoteId, deliveryAddressText: 'Near market' },
    });
    const orderId = order.json<{ orderId: string }>().orderId;
    const pay = await app.inject({
      method: 'POST',
      url: `/orders/${orderId}/pay`,
      headers: auth(),
    });
    expect(pay.statusCode).toBe(200);
    return { orderId, ...pay.json<{ gatewayOrderId: string; amountPaise: number }>() };
  }

  function webhook(event: Record<string, unknown>, signature?: string | null) {
    const raw = JSON.stringify(event);
    const sig = signature === undefined ? gateway.sign(raw) : signature;
    return app.inject({
      method: 'POST',
      url: '/webhooks/payments',
      headers: {
        'content-type': 'application/json',
        ...(sig === null ? {} : { 'x-webhook-signature': sig }),
      },
      payload: raw,
    });
  }

  const captured = (
    o: { gatewayOrderId: string; amountPaise: number },
    over: Record<string, unknown> = {},
  ) => ({
    eventId: 'evt-1',
    type: 'captured',
    gatewayOrderId: o.gatewayOrderId,
    gatewayPaymentId: 'pay-1',
    amountPaise: o.amountPaise,
    ...over,
  });

  async function placedOrder() {
    const o = await placeAndStart();
    expect((await webhook(captured(o))).json()).toEqual({ result: 'confirmed' });
    return o;
  }

  async function prepare(role = 'owner') {
    const o = await placedOrder();
    const row = (
      await db.pool.query(
        'SELECT so.id,so.shop_id FROM shop_orders so JOIN order_items i ON i.shop_order_id=so.id WHERE i.product_id=$1',
        [productId],
      )
    ).rows[0];
    await db.pool.query(
      "INSERT INTO shop_members(shop_id,user_id,member_role) SELECT $1,id,$2 FROM users WHERE phone='+919876511111'",
      [row.shop_id, role],
    );
    return { ...o, id: row.id, shopId: row.shop_id };
  }
  const call = (id: string, action: string) =>
    app.inject({
      method: 'POST',
      url: '/seller/orders/' + id + '/' + action,
      headers: auth(),
      payload: ['reject', 'cancel'].includes(action) ? { reason: 'Sold out' } : {},
    });
  const one = async (sql: string) => (await db.pool.query(sql)).rows[0];
  it('allows staff to accept and mark ready but prevents rejection, cancellation and backwards transitions', async () => {
    const o = await prepare('staff');
    expect(
      (await app.inject({ method: 'GET', url: '/seller/orders', headers: auth() })).json(),
    ).toHaveLength(1);
    for (const [action, status] of [
      ['reject', 403],
      ['ready', 409],
      ['accept', 200],
      ['accept', 200],
      ['cancel', 403],
      ['ready', 200],
      ['accept', 409],
    ] as const)
      expect((await call(o.id, action)).statusCode).toBe(status);
    expect((await one('select status from shop_orders')).status).toBe('ready_for_pickup');
  });
  it('rejects access after membership removal', async () => {
    const o = await prepare();
    await db.pool.query('UPDATE shop_members SET is_active=false');
    expect((await call(o.id, 'accept')).statusCode).toBe(403);
  });
  it('refunds all fees exactly once on competing seller cancellations', async () => {
    const o = await prepare();
    await call(o.id, 'accept');
    const results = await Promise.all([call(o.id, 'cancel'), call(o.id, 'cancel')]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect(await one('select status,amount_paise from refunds')).toEqual({
      status: 'completed',
      amount_paise: String(o.amountPaise),
    });
    expect((await one('select quantity_available from inventory')).quantity_available).toBe(10);
    expect((await one('select count(*) from strikes')).count).toBe('1');
  });
  it('refunds only the rejected shop, then cancels the balance without a second stock release', async () => {
    const s =
      await one(`INSERT INTO shops(seller_user_id,name,address_text,lat,lng,is_open,onboarding_status)
 SELECT seller_user_id,'Second','Test',lat,lng,true,'approved' FROM shops RETURNING id`);
    second = (
      await db.pool.query(
        `INSERT INTO products(shop_id,category_id,name,price_paise)
 SELECT $1,category_id,'More',10000 FROM products RETURNING id`,
        [s.id],
      )
    ).rows[0].id;
    await db.pool.query('UPDATE inventory SET quantity_available=10');
    const o = await prepare();
    expect((await call(o.id, 'reject')).statusCode).toBe(200);
    expect((await one('SELECT amount_paise FROM refunds')).amount_paise).toBe('60000');
    expect((await one('SELECT status FROM payments')).status).toBe('captured');
    expect((await one('SELECT payment_status FROM orders')).payment_status).toBe(
      'partially_refunded',
    );
    expect((await one('SELECT sum(quantity_reserved) n FROM inventory')).n).toBe('1');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/orders/' + o.orderId + '/cancel',
          headers: auth(),
        })
      ).statusCode,
    ).toBe(200);
    expect((await one("SELECT sum(amount_paise) n FROM refunds WHERE status='completed'")).n).toBe(
      String(o.amountPaise),
    );
    expect((await one('SELECT status FROM payments')).status).toBe('refunded');
    expect((await one('SELECT sum(quantity_available) n FROM inventory')).n).toBe('20');
  });
  it('times out once at ten minutes and creates a pending fine on the third strike', async () => {
    const o = await prepare();
    await db.pool.query(
      "INSERT INTO strikes(subject_type,subject_id,reason,created_at) SELECT 'shop',$1,'earlier',$2 FROM generate_series(1,2)",
      [o.shopId, new Date(nowMs - 1000)],
    );
    nowMs += 599999;
    await service.sweep();
    expect((await one('SELECT count(*) FROM refunds')).count).toBe('0');
    nowMs++;
    await Promise.all([service.sweep(), service.sweep()]);
    expect(await one('SELECT status,amount_paise FROM shop_fines')).toEqual({
      status: 'pending',
      amount_paise: 4000,
    });
    expect((await one('SELECT count(*) FROM strikes')).count).toBe('3');
  });
  it('pauses at five, denies self reopening and permits an admin to reopen', async () => {
    const o = await prepare();
    await db.pool.query(
      "INSERT INTO strikes(subject_type,subject_id,reason,created_at) SELECT 'shop',$1,'earlier',$2 FROM generate_series(1,4)",
      [o.shopId, new Date(nowMs - 1000)],
    );
    await call(o.id, 'reject');
    await app.inject({
      method: 'PATCH',
      url: '/seller/shop',
      headers: auth(),
      payload: { isOpen: true },
    });
    expect((await one('select is_open from shops')).is_open).toBe(false);
    const reopen = () =>
      app.inject({ method: 'POST', url: '/admin/shops/' + o.shopId + '/reopen', headers: auth() });
    expect((await reopen()).statusCode).toBe(403);
    token = await adminSession(db.pool, PEPPER, (await one('SELECT customer_id FROM orders')).customer_id, nowMs);
    expect((await reopen()).statusCode).toBe(200);
    expect((await one('select is_open from shops')).is_open).toBe(true);
  });
  async function windowOrder() {
    const o = await prepare();
    nowMs = Date.parse('2027-01-01T02:30:00Z');
    await db.pool.query("UPDATE orders SET mode='window',slot_start=$1,slot_end=$2", [
      new Date(nowMs),
      new Date(nowMs + 7200000),
    ]);
    return o;
  }
  it('moves an unanswered window once and refunds on the next miss', async () => {
    await windowOrder();
    await service.sweep();
    expect((await one('select window_moved from orders')).window_moved).toBe(true);
    nowMs += 7200000;
    await service.sweep();
    expect((await one('select payment_status from orders')).payment_status).toBe('refunded');
  });
  it('gives an accepted window ten minutes to be ready', async () => {
    await windowOrder();
    await db.pool.query("UPDATE shop_orders SET status='accepted'");
    nowMs += 599999;
    await service.sweep();
    expect((await one('select status from orders')).status).toBe('placed');
    nowMs++;
    await service.sweep();
    expect((await one('select payment_status from orders')).payment_status).toBe('refunded');
  });

  it('keeps refunds independent of an investigated emergency and waives a pending case', async () => {
    const o = await prepare();
    await db.pool.query(
      "INSERT INTO strikes(subject_type,subject_id,reason,created_at) SELECT 'shop',$1,'earlier',$2 FROM generate_series(1,2)",
      [o.shopId, new Date(nowMs - 1000)],
    );
    await call(o.id, 'reject');
    const post = (url: string) =>
      app.inject({
        method: 'POST',
        url,
        headers: auth(),
        payload: { reason: 'Verified emergency' },
      });
    expect((await post('/seller/orders/' + o.id + '/explain')).statusCode).toBe(200);
    const url = '/admin/shop-orders/' + o.id + '/exempt';
    expect((await post(url)).statusCode).toBe(403);
    token = await adminSession(db.pool, PEPPER, (await one('SELECT customer_id FROM orders')).customer_id, nowMs);
    expect((await post(url)).statusCode).toBe(200);
    expect((await one('select status from shop_fines')).status).toBe('waived');
    expect((await one('select strikes_count from shops')).strikes_count).toBe(2);
    expect((await one('select payment_status from orders')).payment_status).toBe('refunded');
  });
  it('excludes an admin-confirmed outage before a timeout', async () => {
    const o = await prepare();
    token = await adminSession(db.pool, PEPPER, (await one('SELECT customer_id FROM orders')).customer_id, nowMs);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/admin/shop-orders/' + o.id + '/exempt',
          headers: auth(),
          payload: { reason: 'Platform outage' },
        })
      ).statusCode,
    ).toBe(200);
    nowMs += 600000;
    await service.sweep();
    expect((await one('select count(*) from strikes')).count).toBe('0');
    expect((await one('select payment_status from orders')).payment_status).toBe('refunded');
  });
  const rootLogin = async () => {
    token = await adminSession(db.pool, PEPPER, (await one('SELECT customer_id FROM orders')).customer_id, nowMs);
  };
  const readAdmin = (url: string) => app.inject({method:'GET',url,headers:auth()});
  const postAdmin = (url: string, payload: object) => app.inject({method:'POST',url,headers:auth(),payload});
  it('lists orders, driver reviews and issues without private paths or addresses', async () => {
    const o = await prepare();
    await db.pool.query("INSERT INTO driver_profiles(user_id,vehicle_type,bag_capacity_units) SELECT customer_id,'cycle',1 FROM orders");
    await db.pool.query("INSERT INTO driver_documents(driver_id,doc_type,storage_path) SELECT user_id,'photo','private/driver' FROM driver_profiles");
    await db.pool.query("INSERT INTO issue_reports(order_id,reporter_id,reason,photo_path) SELECT id,customer_id,'Damaged','private/photo' FROM orders");
    expect((await readAdmin('/admin/issues')).statusCode).toBe(403);
    await rootLogin();
    expect((await readAdmin('/admin/orders?limit=0')).statusCode).toBe(400);
    const orders = (await readAdmin('/admin/orders?status=placed')).json().orders;
    expect(orders).toHaveLength(1);
    const detail = await readAdmin('/admin/orders/'+orders[0].id);
    expect(detail.json().shops[0].id).toBe(o.id);
    expect(detail.body).not.toContain('delivery_address');
    const drivers = await readAdmin('/admin/drivers');
    expect(drivers.json().drivers).toHaveLength(1);
    expect(drivers.body).not.toContain('private/');
    const issues = await readAdmin('/admin/issues');
    expect(issues.json().issues[0].has_photo).toBe(true);
    expect(issues.body).not.toContain('private/');
    await db.pool.query("UPDATE admin_accounts SET is_super=false");
    await db.pool.query("INSERT INTO admin_permissions(user_id,admin_role) SELECT customer_id,'support' FROM orders");
    expect((await readAdmin('/admin/issues')).statusCode).toBe(200);
    expect((await readAdmin('/admin/drivers')).statusCode).toBe(403);
    expect((await postAdmin('/admin/issues/'+issues.json().issues[0].id+'/decision',{status:'rejected',reason:'Test reason'})).statusCode).toBe(403);
  });
  it('records exactly one dispute outcome without automatically issuing a refund', async () => {
    await prepare();
    await rootLogin();
    const row = await one("INSERT INTO issue_reports(order_id,reporter_id,reason) SELECT id,customer_id,'Damaged' FROM orders RETURNING id");
    const url = '/admin/issues/'+row.id+'/decision';
    const body = {status:'approved',reason:'Reviewed evidence',bearer:'platform'};
    expect((await postAdmin(url,{...body,refund_paise:500})).statusCode).toBe(400);
    const results = await Promise.all([postAdmin(url,body),postAdmin(url,body)]);
    expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
    expect((await one("SELECT count(*) FROM audit_logs WHERE action='admin.issue_decision'")).count).toBe('1');
    expect((await one("SELECT count(*) FROM refunds")).count).toBe('0');
  });
  it('protects the full explanation period and prevents contradictory fine decisions', async () => {
    const o = await prepare();
    await db.pool.query("INSERT INTO strikes(subject_type,subject_id,reason,created_at) SELECT 'shop',$1,'earlier',$2 FROM generate_series(1,2)",[o.shopId,new Date(nowMs-1000)]);
    await call(o.id,'reject');
    await rootLogin();
    const fine = (await readAdmin('/admin/fines')).json().fines[0];
    const url = '/admin/fines/'+fine.id+'/decision';
    const body = {status:'approved',reason:'Investigation complete'};
    expect((await postAdmin(url,body)).statusCode).toBe(409);
    await db.pool.query("UPDATE shop_fines SET explain_until=$1",[new Date(nowMs)]);
    expect((await postAdmin(url,body)).statusCode).toBe(200);
    expect((await postAdmin(url,{...body,status:'waived'})).statusCode).toBe(409);
    expect((await postAdmin('/admin/shop-orders/'+o.id+'/exempt',{reason:'Incident reviewed'})).statusCode).toBe(409);
    expect((await one('SELECT failure_exemption FROM shop_orders')).failure_exemption).toBeNull();
    expect((await one('SELECT status FROM shop_fines')).status).toBe('approved');
  });
  it('reports captures by India date and counts subsequent refunds once', async () => {
    const o = await prepare();
    await call(o.id,'reject');
    await rootLogin();
    const amount = (await one('SELECT amount_paise FROM payments')).amount_paise;
    await db.pool.query("UPDATE payments SET captured_at='2026-12-15T18:30:00Z'");
    expect((await readAdmin('/admin/reports/daily?date=2026-12-15')).json().grossCapturedPaise).toBe('0');
    expect((await readAdmin('/admin/reports/daily?date=2026-12-16')).json()).toMatchObject({
      grossCapturedPaise:amount,refundedToDatePaise:amount,netCollectedPaise:'0',captureCount:1,
    });
    expect((await readAdmin('/admin/reports/daily?date=2026-02-30')).statusCode).toBe(400);
    expect((await readAdmin('/admin/refunds?status=completed')).json().refunds).toHaveLength(1);
    await db.pool.query("UPDATE payments SET captured_at=$1",[new Date(nowMs)]);
    expect((await readAdmin('/admin/dashboard')).json().finance.grossCapturedTodayPaise).toBe(amount);
  });
  it('limits payout details to Finance and Super Admin and preserves exact paise', async () => {
    await prepare();
    await rootLogin();
    const row = await one(`INSERT INTO payouts(kind,owner_user_id,cutoff_at,gross_paise,net_paise,status,utr_ref)
      SELECT 'seller',customer_id,now(),9007199254740993,9007199254740993,'ready','private-transfer' FROM orders RETURNING id`);
    await db.pool.query("INSERT INTO payout_lines(payout_id,ref_type,ref_id,amount_paise) SELECT $1,'shop_order',id,9007199254740993 FROM shop_orders",[row.id]);
    await db.pool.query("UPDATE admin_accounts SET is_super=false");
    await db.pool.query("INSERT INTO admin_permissions(user_id,admin_role) SELECT customer_id,'finance' FROM orders");
    expect((await readAdmin('/admin/payouts?kind=driver')).json().payouts).toHaveLength(0);
    expect((await readAdmin('/admin/payouts?status=ready')).json().payouts).toHaveLength(1);
    const detail = await readAdmin('/admin/payouts/'+row.id);
    expect(detail.json().lines[0].amountPaise).toBe('9007199254740993');
    expect(detail.body).not.toContain('private-transfer');
    expect((await readAdmin('/admin/audit')).statusCode).toBe(403);
    await db.pool.query("UPDATE admin_permissions SET admin_role='operations'");
    for(const path of ['/admin/payouts','/admin/payouts/'+row.id,'/admin/refunds','/admin/reports/daily?date=2026-12-15']){
      expect((await readAdmin(path)).statusCode).toBe(403);
    }
  });
  it('requires fresh verification, safe bounds and a matching prior setting', async () => {
    await prepare();
    await rootLogin();
    const patch = (key: string,value: number) => app.inject({method:'PATCH',url:'/admin/settings/'+key,headers:auth(),payload:{value,expected:2,reason:'Pilot scheduling'}});
    const key = 'orders.slot_max_days_ahead';
    expect((await readAdmin('/admin/settings')).json().editable).toContain(key);
    expect((await patch('admin.idle_minutes',1)).statusCode).toBe(400);
    expect((await patch(key,8)).statusCode).toBe(400);
    const results = await Promise.all([patch(key,3),patch(key,4)]);
    expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
    const audit = await readAdmin('/admin/audit');
    expect(audit.json().events.filter((e:{action:string})=>e.action==='admin.setting_changed')).toHaveLength(1);
    expect(audit.body).not.toContain('Pilot scheduling');
    nowMs+=300000;
    expect((await patch(key,5)).statusCode).toBe(403);
  });
});
