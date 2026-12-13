import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { MockGateway } from '../src/services/gateway.js';
import { PaymentService } from '../src/services/payments.js';
import { SettingsService } from '../src/services/settings.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const PEPPER = 'test-auth-pepper-0123456789abcdef';
const POINT = { lat: 27.5, lng: 94.5 };

describe('payments and unpaid cancel (real Postgres)', () => {
  let db: ScratchDatabase;
  let app: FastifyInstance;
  let gateway: MockGateway;
  let payments: PaymentService;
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

  async function state() {
    const res = await db.pool.query(
      `SELECT o.status, o.payment_status,
         (SELECT quantity_available FROM inventory) AS available,
         (SELECT quantity_reserved FROM inventory) AS reserved,
         (SELECT count(*)::int FROM refunds) AS refunds,
         (SELECT count(*)::int FROM ledger_transactions) AS ledger
       FROM orders o`,
    );
    return res.rows[0];
  }

  async function balance(code: string): Promise<number> {
    const res = await db.pool.query<{ n: string }>(
      `SELECT coalesce(sum(e.credit_paise - e.debit_paise), 0) AS n
       FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE a.code = $1`,
      [code],
    );
    return Number(res.rows[0]!.n);
  }

  const waiting = { status: 'pending_payment', payment_status: 'unpaid', available: 8, reserved: 2 };
  const placed = { status: 'placed', payment_status: 'paid', available: 8, reserved: 2 };

  it('confirms an order only once, however often the gateway repeats itself', async () => {
    const o = await placeAndStart();
    const results = await Promise.all([webhook(captured(o)), webhook(captured(o))]);
    expect(results.map((r) => r.json().result).sort()).toEqual(['confirmed', 'duplicate']);
    const newEventId = await webhook(captured(o, { eventId: 'evt-2' }));
    expect(newEventId.json()).toEqual({ result: 'duplicate' });
    expect(await state()).toEqual({ ...placed, refunds: 0, ledger: 1 });
    expect(await balance('ORDER_HOLD')).toBe(o.amountPaise);
    expect(await balance('GATEWAY_CLEARING')).toBe(-o.amountPaise);
  });

  it('rejects unsigned and forged messages without changing anything', async () => {
    const o = await placeAndStart();
    expect((await webhook(captured(o), null)).statusCode).toBe(401);
    expect((await webhook(captured(o), 'a'.repeat(64))).statusCode).toBe(401);
    expect((await webhook({ hello: 'x' })).statusCode).toBe(400);
    expect(await state()).toEqual({ ...waiting, refunds: 0, ledger: 0 });
  });

  it('keeps the order waiting and marks a refund when the amount is wrong', async () => {
    const o = await placeAndStart();
    const res = await webhook(captured(o, { amountPaise: o.amountPaise - 1 }));
    expect(res.json()).toEqual({ result: 'refund_due' });
    expect(await state()).toEqual({ ...waiting, refunds: 1, ledger: 1 });
  });

  it('refunds a second payment for the same order', async () => {
    const o = await placeAndStart();
    await webhook(captured(o));
    const second = await webhook(captured(o, { eventId: 'evt-2', gatewayPaymentId: 'pay-2' }));
    expect(second.json()).toEqual({ result: 'refund_due' });
    expect(await state()).toEqual({ ...placed, refunds: 1, ledger: 2 });
    expect(await balance('CUSTOMER_REFUND_PAYABLE')).toBe(o.amountPaise);
  });

  it('cancels after 10 minutes, frees stock once, and refunds a late payment', async () => {
    const o = await placeAndStart();
    nowMs += 9 * 60_000;
    expect(await payments.cancelUnpaidOrders()).toBe(0);
    nowMs += 2 * 60_000;
    const runs = await Promise.all([payments.cancelUnpaidOrders(), payments.cancelUnpaidOrders()]);
    expect(runs[0] + runs[1]).toBe(1);
    expect(await state()).toMatchObject({ status: 'cancelled', available: 10, reserved: 0 });

    const late = await webhook(captured(o));
    expect(late.json()).toEqual({ result: 'refund_due' });
    expect(await state()).toEqual({
      status: 'cancelled',
      payment_status: 'paid',
      available: 10,
      reserved: 0,
      refunds: 1,
      ledger: 1,
    });
  });

  it('asks the gateway before cancelling, and keeps the order if it cannot answer', async () => {
    const o = await placeAndStart();
    nowMs += 11 * 60_000;
    const original = gateway.fetchStatus.bind(gateway);
    gateway.fetchStatus = async () => {
      throw new Error('gateway down');
    };
    expect(await payments.cancelUnpaidOrders()).toBe(0);
    gateway.fetchStatus = original;
    gateway.statuses.set(o.gatewayOrderId, {
      status: 'captured',
      gatewayPaymentId: 'pay-1',
      amountPaise: o.amountPaise,
    });
    expect(await payments.cancelUnpaidOrders()).toBe(0);
    expect(await state()).toEqual({ ...placed, refunds: 0, ledger: 1 });
  });

  it('checks the gateway when the customer asks, and hides other orders', async () => {
    const o = await placeAndStart();
    const url = `/orders/${o.orderId}/payment`;
    const before = await app.inject({ method: 'GET', url, headers: auth() });
    expect(before.json()).toMatchObject({ paymentStatus: 'unpaid' });
    gateway.statuses.set(o.gatewayOrderId, {
      status: 'captured',
      gatewayPaymentId: 'pay-1',
      amountPaise: o.amountPaise,
    });
    const after = await app.inject({ method: 'GET', url, headers: auth() });
    expect(after.json()).toMatchObject({ status: 'placed', paymentStatus: 'paid' });
    const unknown = await app.inject({
      method: 'GET',
      url: '/orders/00000000-0000-0000-0000-000000000000/payment',
      headers: auth(),
    });
    expect(unknown.statusCode).toBe(404);
    const again = await app.inject({ method: 'POST', url: `/orders/${o.orderId}/pay`, headers: auth() });
    expect(again.statusCode).toBe(409);
  });
});
