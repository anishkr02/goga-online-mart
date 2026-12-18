import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import type {
  CheckoutRequest, GatewayEvent, GatewayStatus, PaymentGateway, RefundRequest, RefundResult,
} from './gateway.js';

const base = 'https://sandbox.cashfree.com/pg/orders';
const unavailable = () => new HttpError(503, 'Payment provider unavailable');
const identifier = z.union([z.string().regex(/^\d+$/), z.number().int().positive().safe()]).transform(String);
const orderId = z.string().regex(/^[a-zA-Z0-9_-]{3,45}$/);
const payment = z.object({
  cf_payment_id: identifier,
  payment_currency: z.literal('INR'),
  payment_amount: z.number(),
  payment_status: z.string(),
});
const session = z.object({
  order_id: orderId, order_amount: z.number(), order_currency: z.literal('INR'),
  order_status: z.literal('ACTIVE'), payment_session_id: z.string().min(1),
});
const refundRecord = z.object({
  order_id: orderId, refund_id: z.string(), cf_payment_id: identifier, cf_refund_id: identifier,
  refund_currency: z.literal('INR'), refund_amount: z.number(), refund_status: z.string(),
});

// Parse the decimal representation. Reject sub-paise amounts instead of rounding them.
function paise(value: number): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw unavailable();
  const amount = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount <= 0) throw unavailable();
  return amount;
}

function rupees(amount: number): number {
  const value = amount / 100;
  if (paise(value) !== amount) throw unavailable();
  return value;
}

export class CashfreeSandbox implements PaymentGateway {
  readonly name = 'cashfree_sandbox';

  constructor(
    private readonly clientId: string,
    private readonly secret: string,
    private readonly request: typeof fetch = fetch,
  ) {}

  private async call(path: string, write?: { key: string; body: object }, allowMissing = false): Promise<unknown> {
    try {
      const res = await this.request(base + path, {
        method: write ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: {
          'x-api-version': '2026-01-01',
          'x-client-id': this.clientId,
          'x-client-secret': this.secret,
          ...(write ? { 'Content-Type': 'application/json', 'x-idempotency-key': write.key } : {}),
        },
        body: write ? JSON.stringify(write.body) : undefined,
      });
      if (!res.ok) {
        await res.body?.cancel();
        if (allowMissing && res.status === 404) return undefined;
        throw unavailable();
      }
      return await res.json();
    } catch {
      // Never expose request headers, customer details or provider response bodies.
      throw unavailable();
    }
  }

  async createOrder(input: CheckoutRequest) {
    const phone = input.customerPhone.replace(/^\+?91(?=\d{10}$)/, '');
    if (!/^\d{10}$/.test(phone)) throw new HttpError(422, 'Indian mobile number required');
    if (input.amountPaise < 100) throw new HttpError(422, 'Minimum payment is one rupee');
    const id = orderId.parse(input.orderId);
    // The stable idempotency key also covers a timeout before the local commit.
    const result = input.existingGatewayOrderId
      ? await this.call('/' + id)
      : await this.call('', { key: id, body: {
          order_id: id, order_currency: 'INR', order_amount: rupees(input.amountPaise),
          customer_details: { customer_id: input.customerId.replaceAll('-', ''), customer_phone: phone },
        } });
    const parsed = session.safeParse(result);
    if (!parsed.success || parsed.data.order_id !== id || paise(parsed.data.order_amount) !== input.amountPaise) {
      throw unavailable();
    }
    return { provider: this.name, environment: 'sandbox' as const,
      gatewayOrderId: id, paymentSessionId: parsed.data.payment_session_id };
  }

  verifySignature(raw: Buffer, signature: string, timestamp?: string): boolean {
    if (!timestamp || !/^\d{13}$/.test(timestamp)) return false;
    const expected = createHmac('sha256', this.secret).update(timestamp).update(raw).digest('base64');
    const given = Buffer.from(signature);
    return given.length === expected.length && timingSafeEqual(given, Buffer.from(expected));
  }

  parseEvent(raw: Buffer): GatewayEvent {
    const event = z.object({
      type: z.enum(['PAYMENT_SUCCESS_WEBHOOK', 'PAYMENT_FAILED_WEBHOOK', 'PAYMENT_USER_DROPPED_WEBHOOK']),
      data: z.object({
        order: z.object({ order_id: orderId, order_currency: z.literal('INR') }),
        payment,
      }),
    }).parse(JSON.parse(raw.toString('utf8')));
    const p = event.data.payment;
    const expected = {
      PAYMENT_SUCCESS_WEBHOOK: 'SUCCESS',
      PAYMENT_FAILED_WEBHOOK: 'FAILED',
      PAYMENT_USER_DROPPED_WEBHOOK: 'USER_DROPPED',
    }[event.type];
    if (p.payment_status !== expected) throw new Error('Inconsistent payment status');
    return {
      eventId: event.type + ':' + p.cf_payment_id,
      type: expected === 'SUCCESS' ? 'captured' : 'failed',
      gatewayOrderId: event.data.order.order_id,
      gatewayPaymentId: p.cf_payment_id,
      amountPaise: paise(p.payment_amount),
    };
  }

  async fetchStatus(id: string): Promise<GatewayStatus> {
    const result = await this.call('/' + orderId.parse(id) + '/payments');
    const attempts = z.array(z.object({ order_id: orderId, payment_status: z.string() })).safeParse(result);
    if (!attempts.success || attempts.data.some(p => p.order_id !== id)) throw unavailable();
    const index = attempts.data.findIndex(p => p.payment_status === 'SUCCESS');
    if (index < 0) {
      if (attempts.data.some(p => !['FAILED', 'CANCELLED', 'USER_DROPPED', 'VOID'].includes(p.payment_status))) {
        throw unavailable(); // An unresolved attempt must survive the unpaid-order sweep.
      }
      return { status: 'pending' };
    }
    const captured = payment.safeParse((result as unknown[])[index]);
    if (!captured.success) throw unavailable();
    return { status: 'captured', gatewayPaymentId: captured.data.cf_payment_id,
      amountPaise: paise(captured.data.payment_amount) };
  }

  checkRefund(input: RefundRequest) { return this.refund(input,true); }

  async refund(input: RefundRequest, readOnly=false): Promise<RefundResult> {
    const path = '/' + orderId.parse(input.gatewayOrderId) + '/refunds';
    const id = z.string().uuid().parse(input.refundId);
    // Read before retrying so a pending refund can advance without another POST.
    let data = await this.call(path + '/' + id, undefined, true);
    if (data === undefined && readOnly) throw new HttpError(409,'Unknown refund');
    if (data === undefined) {
      // Refund creation targets the order. Never guess between successful captures.
      const attempts = z.array(z.object({
        order_id: orderId, payment_status: z.string(), cf_payment_id: identifier,
      })).safeParse(await this.call('/' + input.gatewayOrderId + '/payments'));
      if (!attempts.success || attempts.data.some(p => p.order_id !== input.gatewayOrderId)) throw unavailable();
      const successes = attempts.data.filter(p => p.payment_status === 'SUCCESS');
      if (successes.length !== 1 || successes[0]!.cf_payment_id !== input.gatewayPaymentId) {
        throw new HttpError(503, 'Refund requires payment reconciliation');
      }
      data = await this.call(path, { key: id, body: {
        refund_id: id, refund_amount: rupees(input.amountPaise), refund_note: 'NijoMart order refund',
      } });
    }
    const parsed = refundRecord.safeParse(Array.isArray(data) && data.length === 1 ? data[0] : data);
    if (!parsed.success) throw unavailable();
    const row = parsed.data;
    if (row.order_id !== input.gatewayOrderId || row.refund_id !== id ||
        row.cf_payment_id !== input.gatewayPaymentId || paise(row.refund_amount) !== input.amountPaise) {
      throw unavailable();
    }
    return {
      gatewayRefundId: row.cf_refund_id,
      status: row.refund_status === 'SUCCESS' ? 'completed'
        : ['FAILED', 'CANCELLED'].includes(row.refund_status) ? 'failed' : 'pending',
    };
  }
}
