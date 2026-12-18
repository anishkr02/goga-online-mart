import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { CashfreeSandbox } from '../src/services/cashfree.js';
import { configuredGateway } from '../src/services/payment-provider.js';
import { loadEnv } from '../src/config/env.js';

const orderId = 'bb29251b-93f4-425b-a0c3-fa1c9092cb7a';
const refundId = '54c99230-90a8-45b2-a696-011cfec612cd';
const checkout = { orderId, amountPaise: 1001, customerId: orderId, customerPhone: '+919876511111' };
const attempt = { order_id: orderId, cf_payment_id: '812', payment_amount: 10.01,
  payment_currency: 'INR', payment_status: 'SUCCESS' };
const refund = { refundId, gatewayOrderId: orderId, gatewayPaymentId: '812', amountPaise: 101 };
const record = { refund_id: refundId, order_id: orderId, cf_payment_id: '812', cf_refund_id: '567',
  refund_amount: 1.01, refund_currency: 'INR', refund_status: 'SUCCESS' };
const sandbox = (request: typeof fetch) => new CashfreeSandbox('test-client', 'placeholder', request);
const env = loadEnv({ NODE_ENV:'test', DATABASE_URL: 'test', OTP_PEPPER: 'a'.repeat(20), AUTH_TOKEN_PEPPER: 'b'.repeat(20) });

describe('Cashfree sandbox contract without external requests', () => {
  it('preserves mock/off defaults and requires explicit sandbox configuration', () => {
    expect(configuredGateway(env)).toBeUndefined();
    const mock = { ...env, PAYMENT_WEBHOOK_SECRET: 'c'.repeat(24) };
    expect(configuredGateway(mock)?.name).toBe('mock');
    expect(configuredGateway({ ...mock, PAYMENT_PROVIDER: 'off' })).toBeUndefined();
    expect(() => configuredGateway({ ...mock, PAYMENT_PROVIDER: 'cashfree_sandbox' })).toThrow(/credentials/);
    const config = { ...mock, PAYMENT_PROVIDER: 'cashfree_sandbox' as const,
      CASHFREE_CLIENT_ID: 'test-client', CASHFREE_CLIENT_SECRET: 'placeholder' };
    expect(configuredGateway(config)?.name).toBe('cashfree_sandbox');
    expect(() => configuredGateway({ ...config, NODE_ENV: 'production' })).toThrow(/production/);
  });

  it('uses stable checkout idempotency, INR and the authenticated customer phone', async () => {
    const session = { order_id: orderId, order_status: 'ACTIVE', order_amount: 10.01,
      order_currency: 'INR', payment_session_id: 'test-session' };
    const request = vi.fn<typeof fetch>(async () => Response.json(session));
    const gateway = sandbox(request);
    const first = await gateway.createOrder(checkout);
    expect(first).toEqual({ gatewayOrderId: orderId, provider: 'cashfree_sandbox',
      paymentSessionId: 'test-session', environment: 'sandbox' });
    expect(await gateway.createOrder({ ...checkout, existingGatewayOrderId: orderId })).toEqual(first);
    expect(request.mock.calls[0]![0]).toBe('https://sandbox.cashfree.com/pg/orders');
    expect(request.mock.calls[0]![1]).toMatchObject({ method: 'POST', redirect: 'error',
      headers: { 'x-api-version': '2026-01-01', 'x-idempotency-key': orderId } });
    expect(JSON.parse(String(request.mock.calls[0]![1]?.body))).toMatchObject({
      order_amount: 10.01, order_currency: 'INR', customer_details: { customer_phone: '9876511111' },
    });
    expect(request.mock.calls[1]![1]?.method).toBe('GET');
  });

  it('refuses an unrelated checkout session', async () => {
    const gateway = sandbox(async () => Response.json({ order_id: 'another', order_status: 'ACTIVE',
      order_currency: 'INR', order_amount: 10.01, payment_session_id: 'session' }));
    await expect(gateway.createOrder(checkout)).rejects.toMatchObject({ statusCode: 503 });
  });

  it('never logs or returns a gateway error body to checkout', async () => {
    const gateway = sandbox(async () => new Response('sensitive details', { status: 403 }));
    await expect(gateway.createOrder(checkout)).rejects.toMatchObject({ message: 'Payment provider unavailable' });
  });

  it('reads a successful payment even after a failed attempt', async () => {
    const gateway = sandbox(async () => Response.json([{ ...attempt, payment_status: 'FAILED' }, attempt]));
    expect(await gateway.fetchStatus(orderId)).toEqual({ status: 'captured', amountPaise: 1001, gatewayPaymentId: '812' });
  });

  it.each([{ payment_currency: 'USD' }, { order_id: 'different' }, { payment_amount: 1.011 },
    { payment_status: 'PENDING' }])('fails closed on unresolved or invalid polling responses %j', async change => {
    await expect(sandbox(async () => Response.json([{ ...attempt, ...change }])).fetchStatus(orderId))
      .rejects.toMatchObject({ statusCode: 503 });
  });

  it('validates the timestamp and original bytes and rejects a mismatched event type', () => {
    const gateway = sandbox(vi.fn());
    const raw = Buffer.from(JSON.stringify({ type: 'PAYMENT_FAILED_WEBHOOK',
      data: { order: { order_id: orderId, order_currency: 'INR' }, payment: attempt } }));
    const stamp = '1712345678901';
    const sig = createHmac('sha256', 'placeholder').update(stamp).update(raw).digest('base64');
    expect(gateway.verifySignature(raw, sig, stamp)).toBe(true);
    expect(gateway.verifySignature(raw, sig, '1712345678902')).toBe(false);
    expect(gateway.verifySignature(Buffer.concat([raw, Buffer.from(' ')]), sig, stamp)).toBe(false);
    expect(() => gateway.parseEvent(raw)).toThrow();
  });

  it('submits a partial refund once and later reconciles the pending result', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json([attempt]))
      .mockResolvedValueOnce(Response.json([{ ...record, refund_status: 'PENDING' }]))
      .mockResolvedValueOnce(Response.json(record));
    const gateway = sandbox(request);
    expect((await gateway.refund(refund)).status).toBe('pending');
    expect((await gateway.refund(refund)).status).toBe('completed');
    expect(request.mock.calls.map(c => c[1]?.method)).toEqual(['GET', 'GET', 'POST', 'GET']);
    expect(request.mock.calls[2]![1]?.headers).toMatchObject({ 'x-idempotency-key': refundId });
    expect(JSON.parse(String(request.mock.calls[2]![1]?.body))).toMatchObject({ refund_id: refundId, refund_amount: 1.01 });
  });

  it('never submits an order refund against ambiguous captures', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json([attempt, { ...attempt, cf_payment_id: '813' }]));
    await expect(sandbox(request).refund(refund)).rejects.toThrow(/reconciliation/);
    expect(request.mock.calls.map(c => c[1]?.method)).toEqual(['GET', 'GET']);
  });

  it.each([{ cf_payment_id: '111' }, { refund_id: 'wrong' }, { refund_amount: 1.02 }])(
    'refuses an unrelated refund %j', async change => {
      await expect(sandbox(async () => Response.json({ ...record, ...change })).refund(refund))
        .rejects.toMatchObject({ statusCode: 503 });
    });
});
