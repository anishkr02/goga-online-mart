import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireRole } from '../middleware/auth.js';
import { ProductService } from '../services/products.js';

// Sanity bound against overflow only (Rs 10 lakh); not a business rule.
const grams = z.number().int().positive().max(2147483647);
const handling = z.enum(['oversized', 'fragile', 'long_load', 'goods_vehicle']);
const paise = z.number().int().min(1).max(100_000_000);
const text = (max: number) => z.string().trim().min(1).max(max);
const imageUrl = z
  .string()
  .trim()
  .url()
  .max(500)
  .refine((u) => u.startsWith('https://'), 'Image link must start with https://');
const sku = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dot, dash or underscore');

// strict(): a seller can never send fields such as perishable, commission or shop.
const createSchema = z
  .object({
    categoryId: z.string().uuid(),
    packedWeightG: grams.optional(),
    handling: handling.optional(),
    name: z.string().trim().min(2).max(120),
    pricePaise: paise,
    mrpPaise: paise.optional(),
    description: text(1000).optional(),
    imageUrl: imageUrl.optional(),
    sku: sku.optional(),
    unitLabel: text(30).optional(),
    isHotFood: z.boolean().optional(),
    isActive: z.boolean().optional(),
    isAvailable: z.boolean().optional(),
    trackStock: z.boolean().optional(),
    quantity: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();

// The category cannot be changed by a seller: it sets the commission rate.
const changesSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    pricePaise: paise,
    mrpPaise: paise.nullable(),
    packedWeightG: grams.nullable(),
    handling: handling.nullable(),
    description: text(1000).nullable(),
    imageUrl: imageUrl.nullable(),
    sku: sku.nullable(),
    unitLabel: text(30).nullable(),
    isHotFood: z.boolean(),
    isActive: z.boolean(),
    isAvailable: z.boolean(),
    trackStock: z.boolean(),
  })
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Send at least one field to change');

const stockSchema = z
  .object({
    onHand: z.number().int().min(0).max(1_000_000),
    lowStockThreshold: z.number().int().min(0).max(1_000_000).optional(),
    note: text(200).optional(),
  })
  .strict();

const previewSchema = z
  .object({ categoryId: z.string().uuid(), pricePaise: paise, mrpPaise: paise.optional() })
  .strict();

const idSchema = z.object({ id: z.string().uuid() });
const listSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
const movementsSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });

export function registerProductRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; authTokenPepper: string; nowFn: () => number },
): void {
  // Any signed-in user may call; shop access is checked from shop_members.
  const guard = {
    preHandler: [createRequireRole(deps.pool, deps.authTokenPepper, ['customer'], deps.nowFn)],
  };
  const service = new ProductService(deps.pool);

  app.get('/seller/categories', guard, async () => service.categories());

  app.get('/seller/products', guard, async (request) => {
    const { limit, offset } = listSchema.parse(request.query);
    return service.list(request.auth!.userId, limit, offset);
  });

  app.post('/seller/products', guard, async (request, reply) =>
    reply.code(201).send(await service.create(request.auth!.userId, createSchema.parse(request.body))),
  );

  app.post('/seller/products/preview-price', guard, async (request) => {
    const body = previewSchema.parse(request.body);
    return service.preview(request.auth!.userId, body.categoryId, body.pricePaise, body.mrpPaise ?? null);
  });

  app.get('/seller/products/:id', guard, async (request) =>
    service.get(request.auth!.userId, idSchema.parse(request.params).id),
  );

  app.patch('/seller/products/:id', guard, async (request) =>
    service.update(
      request.auth!.userId,
      idSchema.parse(request.params).id,
      changesSchema.parse(request.body),
    ),
  );

  app.put('/seller/products/:id/stock', guard, async (request) =>
    service.setStock(
      request.auth!.userId,
      idSchema.parse(request.params).id,
      stockSchema.parse(request.body),
    ),
  );

  app.get('/seller/products/:id/stock-history', guard, async (request) =>
    service.movements(
      request.auth!.userId,
      idSchema.parse(request.params).id,
      movementsSchema.parse(request.query).limit,
    ),
  );
}

export { createSchema, changesSchema, stockSchema, previewSchema, listSchema, movementsSchema };
