import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireRole } from '../middleware/auth.js';
import type { DistanceProvider } from '../pricing/distance.js';
import { QuoteService } from '../services/quotes.js';
import type { SettingsService } from '../services/settings.js';

const quoteBodySchema = z.object({
  mode: z.enum(['window', 'on_demand']),
  deliveryLat: z.number().finite().min(-90).max(90),
  deliveryLng: z.number().finite().min(-180).max(180),
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        qty: z.number().int().min(1).max(2147483647),
      }),
    )
    .min(1)
    .max(50),
});

export function registerQuoteRoutes(
  app: FastifyInstance,
  deps: {
    pool: Pool;
    settings: SettingsService;
    authTokenPepper: string;
    distanceProvider?: DistanceProvider;
    nowFn: () => number;
  },
): void {
  const requireCustomer = createRequireRole(
    deps.pool,
    deps.authTokenPepper,
    ['customer'],
    deps.nowFn,
  );
  const service = new QuoteService(
    deps.pool,
    deps.settings,
    deps.distanceProvider,
    deps.nowFn,
  );

  app.post('/quotes', { preHandler: [requireCustomer] }, async (request, reply) => {
    const body = quoteBodySchema.parse(request.body);
    const result = await service.createQuote(request.auth!.userId, body);
    return reply.code(200).send(result);
  });
}

export { quoteBodySchema };
