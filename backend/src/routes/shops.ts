import { adminGuard } from '../middleware/admin.js';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireRole } from '../middleware/auth.js';
import { ShopService } from '../services/shops.js';

const phone = z.string().regex(/^\+91[6-9]\d{9}$/);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const applicationSchema = z.object({
  name: z.string().trim().min(2).max(80),
  addressText: z.string().trim().min(5).max(500),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  phone: phone.optional(),
  landmark: z.string().trim().max(120).optional(),
  description: z.string().trim().max(500).optional(),
});

// strict(): a seller can never send fields such as the approval status.
const changesSchema = z
  .object({
    isOpen: z.boolean().optional(),
    phone: phone.optional(),
    description: z.string().trim().max(500).optional(),
    openingTime: time.optional(),
    closingTime: time.optional(),
  })
  .strict();

const idSchema = z.object({ id: z.string().uuid() });
const listSchema = z.object({
  status: z.enum(['pending_verification', 'approved', 'rejected']).default('pending_verification'),
});
const rejectSchema = z.object({ reason: z.string().trim().min(5).max(500) });

export function registerShopRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; authTokenPepper: string; nowFn: () => number },
): void {
  const guard = (role: 'customer') => ({
    preHandler: [createRequireRole(deps.pool, deps.authTokenPepper, [role], deps.nowFn)],
  });
  const service = new ShopService(deps.pool);

  // Any signed-in user may apply. Shop access is checked from shop_members.
  app.post('/seller/apply', guard('customer'), async (request, reply) => {
    const body = applicationSchema.parse(request.body);
    return reply.code(201).send(await service.apply(request.auth!.userId, body));
  });

  app.get('/seller/shop', guard('customer'), async (request) =>
    service.getOwn(request.auth!.userId),
  );

  app.patch('/seller/shop', guard('customer'), async (request) =>
    service.updateOwn(request.auth!.userId, changesSchema.parse(request.body)),
  );

  app.get('/admin/shops', { preHandler: [adminGuard(deps.pool, deps.authTokenPepper, deps.nowFn, ['operations'])] }, async (request) =>
    service.listForAdmin(listSchema.parse(request.query).status),
  );

  app.post('/admin/shops/:id/approve', { preHandler: [adminGuard(deps.pool, deps.authTokenPepper, deps.nowFn, ['operations'])] }, async (request) => {
    const { id } = idSchema.parse(request.params);
    return service.review(request.auth!.userId, id, 'approved', null);
  });

  app.post('/admin/shops/:id/reject', { preHandler: [adminGuard(deps.pool, deps.authTokenPepper, deps.nowFn, ['operations'])] }, async (request) => {
    const { id } = idSchema.parse(request.params);
    const { reason } = rejectSchema.parse(request.body);
    return service.review(request.auth!.userId, id, 'rejected', reason);
  });
}

export { applicationSchema, changesSchema, listSchema, rejectSchema };
