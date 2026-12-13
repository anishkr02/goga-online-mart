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

/** Every real gateway (Cashfree first) implements this. */
export interface PaymentGateway {
  readonly name: string;
  createOrder(input: {
    orderId: string;
    amountPaise: number;
  }): Promise<{ gatewayOrderId: string; paymentUrl: string }>;
  verifySignature(rawBody: Buffer, signature: string): boolean;
  parseEvent(rawBody: Buffer): GatewayEvent;
  fetchStatus(gatewayOrderId: string): Promise<GatewayStatus>;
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
}
