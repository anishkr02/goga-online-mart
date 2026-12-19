import { windowRules, windowsOn } from '../services/windows.js';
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
    .array(z.object({ productId: z.string().uuid(), qty: z.number().int().min(1).max(2147483647) }))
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

  app.get('/delivery/windows', { preHandler: [requireCustomer] }, async (_request, reply) => {
    const rules = await windowRules(deps.settings);
    const days = await deps.settings.getPositiveIntSetting('orders.slot_max_days_ahead');
    const now = deps.nowFn();
    const day = 86_400_000;
    const slots = [];
    for (let i = 0; i <= days; i++) {
      for (const { start, end } of windowsOn(new Date(now + i * day), rules)) {
        if (+start < now + rules.cutoff * 60_000 || +start > now + days * day) continue;
        if (+end - +start > rules.maxMinutes * 60_000) continue;
        slots.push({ slotStart: start.toISOString(), slotEnd: end.toISOString() });
      }
    }
    return reply.header('Cache-Control', 'no-store').send({ slots });
  });

  app.post('/orders', { preHandler: [requireCustomer] }, async (request, reply) => {
    const key = keySchema.parse(request.headers['idempotency-key']);
    const body = orderBodySchema.parse(request.body);
    const result = await service.placeOrder(request.auth!.userId, key, body);
    return reply.code(result.created ? 201 : 200).send(result.order);
  });
}

export { keySchema, orderBodySchema };
