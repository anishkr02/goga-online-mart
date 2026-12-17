import 'dotenv/config';
import { z } from 'zod';
import { createPool } from './pool.js';
import { MockGateway } from '../services/gateway.js';

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (
    process.env.NODE_ENV !== 'development' ||
    process.env.PAYMENT_PROVIDER !== 'mock' ||
    !secret ||
    secret.length < 16 ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/nijomart_dev' ||
    url.search ||
    !['postgres:', 'postgresql:'].includes(url.protocol)
  )
    throw Error('Local demo only');
  const id = z.string().uuid().parse(process.argv[2]);
  const port = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(process.env.PORT ?? 4000);
  const pool = createPool(url.href);
  try {
    const {
      rows: [payment],
    } = await pool.query(
      `SELECT p.amount_paise,p.gateway_order_id FROM payments p JOIN orders o ON o.id=p.order_id
 WHERE p.gateway='mock' AND p.order_id=$1 AND p.status='created' AND o.status='pending_payment'`,
      [id],
    );
    if (!payment || payment.gateway_order_id !== 'mock_' + id)
      throw Error('No pending mock checkout');
    const body = JSON.stringify({
      eventId: 'demo-' + id,
      type: 'captured',
      gatewayOrderId: payment.gateway_order_id,
      gatewayPaymentId: 'demo-' + id,
      amountPaise: Number(payment.amount_paise),
    });
    const res = await fetch('http://127.0.0.1:' + port + '/webhooks/payments', {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': new MockGateway(secret).sign(body),
      },
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw Error('Mock webhook refused');
    console.log('Local mock event', await res.json());
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error(
    'Mock event refused. Check local demo configuration, order ID and pending mock checkout.',
  );
  process.exitCode = 1;
});
