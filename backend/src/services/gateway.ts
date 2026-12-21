import crypto from 'node:crypto';
import { z } from 'zod';

export interface GatewayEvent {
  eventId: string;
  type: 'captured' | 'failed';
  gatewayOrderId: string;
  gatewayPaymentId: string;
  amountPaise: number;
}

export type GatewayStatus =
  | { status: 'pending' }
  | { status: 'captured'; gatewayPaymentId: string; amountPaise: number };

export interface RefundRequest {
  /** Our id. Sending it again must return the same refund, never pay twice. */
  refundId: string;
  gatewayOrderId: string;
  gatewayPaymentId: string;
  amountPaise: number;
}

export interface RefundResult {
  gatewayRefundId: string;
  status: 'completed' | 'pending' | 'failed';
}

export interface CheckoutRequest {
  orderId: string;
  amountPaise: number;
  customerId: string;
  customerPhone: string;
  existingGatewayOrderId?: string;
}

export type Checkout = { gatewayOrderId: string } & (
  | { paymentUrl: string }
  | { provider: string; paymentSessionId: string; environment: 'sandbox' }
);

/** Every real gateway (Cashfree first) implements this. */
export interface PaymentGateway {
  readonly name: string;
  createOrder(input: CheckoutRequest): Promise<Checkout>;
  verifySignature(rawBody: Buffer, signature: string, timestamp?: string): boolean;
  parseEvent(rawBody: Buffer): GatewayEvent;
  fetchStatus(gatewayOrderId: string): Promise<GatewayStatus>;
  checkRefund?(request: RefundRequest): Promise<RefundResult>;
  refund(request: RefundRequest): Promise<RefundResult>;
}

const eventSchema = z.object({
  eventId: z.string().min(1).max(200),
  type: z.enum(['captured', 'failed']),
  gatewayOrderId: z.string().min(1).max(200),
  gatewayPaymentId: z.string().min(1).max(200),
  amountPaise: z.number().int().positive().safe(),
});

/** Fake gateway for development and tests. No money moves. */
export class MockGateway implements PaymentGateway {
  readonly name = 'mock';
  readonly statuses = new Map<string, GatewayStatus>();

  /** Every distinct refund this fake gateway was asked for, by our refund id. */
  readonly refunds = new Map<string, RefundRequest>();
  refundOutcome: RefundResult['status'] = 'completed';

  constructor(private readonly secret: string) {
    if (secret.length < 16) {
      throw new Error('Payment webhook secret must be at least 16 characters');
    }
  }

  async createOrder(input: { orderId: string; amountPaise: number }) {
    const gatewayOrderId = `mock_${input.orderId}`;
    return { gatewayOrderId, paymentUrl: `mock://pay/${gatewayOrderId}` };
  }

  sign(rawBody: Buffer | string): string {
    return crypto.createHmac('sha256', this.secret).update(rawBody).digest('hex');
  }

  verifySignature(rawBody: Buffer, signature: string): boolean {
    const expected = Buffer.from(this.sign(rawBody));
    const given = Buffer.from(signature);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  parseEvent(rawBody: Buffer): GatewayEvent {
    return eventSchema.parse(JSON.parse(rawBody.toString('utf8')));
  }

  async fetchStatus(gatewayOrderId: string): Promise<GatewayStatus> {
    return this.statuses.get(gatewayOrderId) ?? { status: 'pending' };
  }

  private outcomes = new Map<string,RefundResult>();
  async checkRefund(request: RefundRequest) {
    const result=this.outcomes.get(request.refundId);
    if(!result) throw new Error('Unknown refund');
    return result;
  }
  async refund(request: RefundRequest): Promise<RefundResult> {
    this.refunds.set(request.refundId, request);
    const result={gatewayRefundId:'mockrf_'+request.refundId,status:this.refundOutcome};
    this.outcomes.set(request.refundId,result);
    return result;
  }
}

