import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { MockGateway } from '../src/services/gateway.js';
import { PaymentService } from '../src/services/payments.js';
import { RefundService } from '../src/services/refunds.js';
import { SettingsService } from '../src/services/settings.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const PEPPER = 'test-auth-pepper-0123456789abcdef';
const POINT = { lat: 27.5, lng: 94.5 };

describe('cancel and refund (real Postgres)', () => {
  let db: ScratchDatabase;
  let app: FastifyInstance;
  let gateway: MockGateway;
  let payments: PaymentService;
  let refunds: RefundService;
  let nowMs: number;
  let token: string;
  let productId: string;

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
          coordinates: [[[94, 27], [95, 27], [95, 28], [94, 28], [94, 27]]],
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
    payments = new PaymentService(db.pool, new SettingsService(db.pool), gateway, () => nowMs);
    refunds = new RefundService(db.pool, gateway, () => nowMs);
  });

  afterEach(async () => {
    await db.cleanup();
  });

  const auth = () => ({ authorization: `Bearer ${token}` });

  async function placeAndStart() {
    const body = {
      deliveryLat: POINT.lat,
      deliveryLng: POINT.lng,
      items: [{ productId, qty: 2 }],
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
    const pay = await app.inject({ method: 'POST', url: `/orders/${orderId}/pay`, headers: auth() });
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

  const cancel = (orderId: string) =>
    app.inject({ method: 'POST', url: `/orders/${orderId}/cancel`, headers: auth() });

  async function state() {
    const res = await db.pool.query(
      `SELECT status, payment_status,
         (SELECT quantity_available FROM inventory) AS available,
         (SELECT quantity_reserved FROM inventory) AS reserved,
         (SELECT string_agg(status::text, ',') FROM refunds) AS refunds
       FROM orders`,
    );
    return res.rows[0];
  }

  /** Money still sitting in each account that has any. */
  async function balances() {
    const res = await db.pool.query<{ code: string; n: string }>(
      `SELECT a.code, sum(e.credit_paise - e.debit_paise) AS n
       FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
       GROUP BY a.code HAVING sum(e.credit_paise - e.debit_paise) <> 0`,
    );
    return Object.fromEntries(res.rows.map((r) => [r.code, Number(r.n)]));
  }

  async function addDelivery(orderId: string, status: string) {
    await db.pool.query(
      `INSERT INTO deliveries (order_id, mode, status, full_fee_paise, driver_earning_paise)
       VALUES ($1, 'on_demand', $2, 1000, 800)`,
      [orderId, status],
    );
  }

  const refunded = {
    status: 'cancelled',
    payment_status: 'refunded',
    available: 10,
    reserved: 0,
    refunds: 'completed',
  };

  it('refunds the full amount, frees stock and leaves the books at zero', async () => {
    const o = await placedOrder();
    const res = await cancel(o.orderId);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'cancelled',
      refunds: [{ status: 'completed', amountPaise: o.amountPaise }],
    });
    expect(await state()).toEqual(refunded);
    expect(await balances()).toEqual({});
    expect([...gateway.refunds.values()][0]).toMatchObject({ amountPaise: o.amountPaise });
  });

  it('creates one refund however many times cancel is tapped', async () => {
    const o = await placedOrder();
    const both = await Promise.all([cancel(o.orderId), cancel(o.orderId)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    await cancel(o.orderId);
    await refunds.processRefunds();
    expect(gateway.refunds.size).toBe(1);
    expect(await state()).toEqual(refunded);
    expect(await balances()).toEqual({});
  });

  it('allows a late cancel only while no driver is assigned', async () => {
    const o = await placedOrder();
    nowMs += 60 * 60_000;
    await addDelivery(o.orderId, 'assigned');
    expect((await cancel(o.orderId)).statusCode).toBe(409);
    expect(await state()).toMatchObject({ status: 'placed', reserved: 2, refunds: null });
    await db.pool.query(`UPDATE deliveries SET status = 'offered'`);
    expect((await cancel(o.orderId)).statusCode).toBe(200);
    expect(await state()).toEqual(refunded);
  });

  it('allows cancel in the 2-minute grace even with a driver, never after pickup', async () => {
    const o = await placedOrder();
    await addDelivery(o.orderId, 'picked_up');
    expect((await cancel(o.orderId)).statusCode).toBe(409);
    await db.pool.query(`UPDATE deliveries SET status = 'assigned'`);
    nowMs += 119_000;
    expect((await cancel(o.orderId)).statusCode).toBe(200);
  });

  it('cancels an unpaid order without a refund, then returns a late payment', async () => {
    const o = await placeAndStart();
    expect((await cancel(o.orderId)).json()).toMatchObject({ status: 'cancelled', refunds: [] });
    expect((await webhook(captured(o))).json()).toEqual({ result: 'refund_due' });
    await refunds.processRefunds();
    expect(await state()).toEqual(refunded);
    expect(await balances()).toEqual({});
  });

  it('returns an extra payment and leaves the live order paid', async () => {
    const o = await placedOrder();
    await webhook(captured(o, { eventId: 'evt-2', gatewayPaymentId: 'pay-2' }));
    await refunds.processRefunds();
    expect(await state()).toMatchObject({
      status: 'placed',
      payment_status: 'paid',
      refunds: 'completed',
    });
    expect(await balances()).toEqual({
      ORDER_HOLD: o.amountPaise,
      GATEWAY_CLEARING: -o.amountPaise,
    });
  });

  it('keeps retrying while the gateway is down or slow', async () => {
    const o = await placedOrder();
    const original = gateway.refund.bind(gateway);
    gateway.refund = async () => {
      throw new Error('gateway down');
    };
    expect((await cancel(o.orderId)).statusCode).toBe(200);
    expect(await state()).toMatchObject({ refunds: 'processing', payment_status: 'paid' });
    gateway.refund = original;
    gateway.refundOutcome = 'pending';
    await refunds.processRefunds();
    expect(await state()).toMatchObject({ refunds: 'processing' });
    expect(await balances()).toMatchObject({ CUSTOMER_REFUND_PAYABLE: o.amountPaise });
    gateway.refundOutcome = 'completed';
    await refunds.processRefunds();
    expect(await state()).toEqual(refunded);
  });

  it('shows a refused refund as failed and still owed', async () => {
    const o = await placedOrder();
    gateway.refundOutcome = 'failed';
    await cancel(o.orderId);
    expect(await state()).toMatchObject({ refunds: 'failed', payment_status: 'paid' });
    expect(await balances()).toMatchObject({ CUSTOMER_REFUND_PAYABLE: o.amountPaise });
  });

  it("hides another person's order", async () => {
    await placedOrder();
    const res = await cancel('00000000-0000-0000-0000-000000000000');
    expect(res.statusCode).toBe(404);
    const other = await db.pool.query<{ id: string }>(
      `UPDATE orders SET customer_id = (SELECT seller_user_id FROM shops) RETURNING id`,
    );
    expect((await cancel(other.rows[0]!.id)).statusCode).toBe(404);
  });
});
