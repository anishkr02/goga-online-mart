import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireRole } from '../middleware/auth.js';
import { OrderService } from '../services/orders.js';
import { QuoteService } from '../services/quotes.js';
import type { SettingsService } from '../services/settings.js';

const keySchema = z.string().min(8).max(64);

const orderBodySchema = z.object({
  quoteId: z.string().uuid(),
  deliveryAddressText: z.string().trim().min(5).max(500),
  deliveryLat: z.number().finite().min(-90).max(90),
  deliveryLng: z.number().finite().min(-180).max(180),
  items: z
    .array(z.object({ productId: z.string().uuid(), qty: z.number().int().min(1).max(99) }))
    .min(1)
    .max(50),
  slotStart: z.string().datetime({ offset: true }).optional(),
  slotEnd: z.string().datetime({ offset: true }).optional(),
});

export function registerOrderRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; settings: SettingsService; authTokenPepper: string; nowFn: () => number },
): void {
  const requireCustomer = createRequireRole(
    deps.pool,
    deps.authTokenPepper,
    ['customer'],
    deps.nowFn,
  );
  const service = new OrderService(
    deps.pool,
    deps.settings,
    new QuoteService(deps.pool, deps.settings, undefined, deps.nowFn),
    deps.nowFn,
  );

  app.post('/orders', { preHandler: [requireCustomer] }, async (request, reply) => {
    const key = keySchema.parse(request.headers['idempotency-key']);
    const body = orderBodySchema.parse(request.body);
    const result = await service.placeOrder(request.auth!.userId, key, body);
    return reply.code(result.created ? 201 : 200).send(result.order);
  });
}

export { keySchema, orderBodySchema };
