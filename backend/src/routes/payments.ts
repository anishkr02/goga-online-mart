import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireRole } from '../middleware/auth.js';
import type { PaymentService } from '../services/payments.js';
import type { RefundService } from '../services/refunds.js';

const paramsSchema = z.object({ id: z.string().uuid() });

export function registerPaymentRoutes(
  app: FastifyInstance,
  deps: {
    pool: Pool;
    authTokenPepper: string;
    service: PaymentService;
    refunds: RefundService;
    nowFn: () => number;
  },
): void {
  const requireCustomer = createRequireRole(
    deps.pool,
    deps.authTokenPepper,
    ['customer'],
    deps.nowFn,
  );

  app.post('/orders/:id/pay', { preHandler: [requireCustomer] }, async (request) => {
    const { id } = paramsSchema.parse(request.params);
    return deps.service.startPayment(request.auth!.userId, id);
  });

  app.get('/orders/:id/payment', { preHandler: [requireCustomer] }, async (request) => {
    const { id } = paramsSchema.parse(request.params);
    return deps.service.getStatus(request.auth!.userId, id);
  });

  app.post('/orders/:id/cancel', { preHandler: [requireCustomer] }, async (request) => {
    const { id } = paramsSchema.parse(request.params);
    return deps.refunds.cancelOrder(request.auth!.userId, id);
  });

  // Separate scope: the signature is checked against the exact bytes received.
  void app.register(async (scope) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) =>
      done(null, body),
    );
    scope.post('/webhooks/payments', async (request) => {
      const timestamp = request.headers['x-webhook-timestamp'];
      const header = request.headers['x-webhook-signature'];
      return deps.service.handleWebhook(
        Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
        typeof header === 'string' ? header : undefined,
        typeof timestamp === 'string' ? timestamp : undefined,
      );
    });
  });
}

