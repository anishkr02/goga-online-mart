import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { CatalogueService } from '../services/catalogue.js';
import type { SettingsService } from '../services/settings.js';

const number = (min: number, max: number) => z.coerce.number().finite().min(min).max(max);
const page = {
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
};
const pinFields = { lat: number(-90, 90).optional(), lng: number(-180, 180).optional() };
const bothOrNeither = (v: { lat?: number; lng?: number }) =>
  (v.lat === undefined) === (v.lng === undefined);
const pinMessage = { message: 'Send both lat and lng, or neither' };
const search = z.string().trim().min(2).max(60).optional();
const id = z.string().uuid();

const pinQuery = z.object(pinFields).refine(bothOrNeither, pinMessage);
const shopsQuery = z
  .object({ ...pinFields, ...page, categoryId: id.optional(), q: search })
  .refine(bothOrNeither, pinMessage);
const productsQuery = z
  .object({
    ...pinFields,
    ...page,
    shopId: id.optional(),
    categoryId: id.optional(),
    q: search,
    sort: z.enum(['relevance', 'price_asc', 'price_desc', 'newest', 'name']).default('relevance'),
    inStock: z
      .enum(['true', 'false', '1', '0'])
      .default('false')
      .transform((v) => v === 'true' || v === '1'),
  })
  .refine(bothOrNeither, pinMessage);
const idParams = z.object({ id });

// strict(): a client can never send prices or other fields for the server to trust.
const previewBody = z
  .object({
    items: z
      .array(z.object({ productId: id, qty: z.number().int().min(1).max(2147483647) }).strict())
      .min(1)
      .max(50),
  })
  .strict();

const pin = (v: { lat?: number; lng?: number }) =>
  v.lat === undefined || v.lng === undefined ? undefined : { lat: v.lat, lng: v.lng };

/** Public, read-only browsing. Nothing here needs a login. */
export function registerCatalogueRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; settings: SettingsService },
): void {
  const service = new CatalogueService(deps.pool, deps.settings);

  // Prices and stock change often, so browsers must not keep old answers.
  app.addHook('onSend', async (request, reply) => {
    if (request.url.startsWith('/catalogue')) reply.header('Cache-Control', 'no-store');
  });

  app.get('/catalogue/categories', async () => service.categories());

  app.get('/catalogue/shops', async (request) => {
    const q = shopsQuery.parse(request.query);
    return service.shops({
      pin: pin(q),
      categoryId: q.categoryId,
      search: q.q,
      limit: q.limit,
      offset: q.offset,
    });
  });

  app.get('/catalogue/shops/:id', async (request) => {
    const { id: shopId } = idParams.parse(request.params);
    return service.shop(shopId, pin(pinQuery.parse(request.query)));
  });

  app.get('/catalogue/products', async (request) => {
    const q = productsQuery.parse(request.query);
    return service.products({
      shopId: q.shopId,
      categoryId: q.categoryId,
      search: q.q,
      sort: q.sort,
      inStock: q.inStock,
      pin: pin(q),
      limit: q.limit,
      offset: q.offset,
    });
  });

  app.get('/catalogue/products/:id', async (request) => {
    const { id: productId } = idParams.parse(request.params);
    return service.product(productId, pin(pinQuery.parse(request.query)));
  });

  app.post('/catalogue/cart/preview', async (request) =>
    service.previewCart(previewBody.parse(request.body).items),
  );
}

export { shopsQuery, productsQuery, pinQuery, previewBody };
