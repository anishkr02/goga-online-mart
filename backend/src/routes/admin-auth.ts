import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AdminAccess } from '../services/admin-access.js';
import { adminGuard, type AdminRole } from '../middleware/admin.js';
import { createRequireRole } from '../middleware/auth.js';
const email = z.string().trim().email().max(254).toLowerCase();
const password = z.string().min(12).max(128);
const code = z.string().regex(/^\d{6}$/);
const token = z.string().length(43);
const credentials = z.object({ email, password, code }).strict();
const id = z.string().uuid();
const delegated = z.enum(['operations', 'support', 'finance']);
const all: AdminRole[] = ['operations', 'finance', 'support'];
export function registerAdminAuth(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  key: string | undefined,
  now: () => number,
) {
  const service = new AdminAccess(pool, pepper, key, now);
  const member = { preHandler: adminGuard(pool, pepper, now, all) };
  const root = { preHandler: adminGuard(pool, pepper, now, []) };
  const sensitive = { preHandler: adminGuard(pool, pepper, now, [], true) };
  const customer = { preHandler: createRequireRole(pool, pepper, ['customer'], now) };
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/admin/')) reply.header('Cache-Control', 'no-store');
  });
  app.post('/admin/auth/enroll', customer, async (req) =>
    service.begin(req.auth!.userId, z.object({ token }).strict().parse(req.body).token),
  );
  app.post('/admin/auth/activate', customer, async (req) => {
    const b = z.object({ token, password, code }).strict().parse(req.body);
    return service.activate(req.auth!.userId, b.token, b.password, b.code);
  });
  app.post('/admin/auth/login', async (req) => {
    const b = credentials.parse(req.body);
    return service.login(b.email, b.password, b.code);
  });
  app.post('/admin/auth/reauthenticate', member, async (req) => {
    const b = credentials.parse(req.body);
    return service.login(b.email, b.password, b.code, req.auth!);
  });
  app.get('/admin/auth/me', member, async (req) => ({
    userId: req.auth!.userId,
    ...req.auth!.admin,
  }));
  app.post('/admin/auth/logout', member, async (req) => service.logout(req.auth!));
  app.get('/admin/accounts', root, async () => ({ accounts: await service.list() }));
  app.post('/admin/invitations', sensitive, async (req) => {
    const b = z
      .object({ userId: id, email, role: z.union([delegated, z.literal('super')]) })
      .strict()
      .parse(req.body);
    return service.invite(req.auth!, b.userId, b.email, b.role);
  });
  app.delete('/admin/invitations/:id', sensitive, async (req) =>
    service.revoke(req.auth!, z.object({ id }).parse(req.params).id),
  );
  app.patch('/admin/accounts/:id', sensitive, async (req) => {
    const b = z
      .object({
        enabled: z.boolean(),
        roles: z
          .array(delegated)
          .min(1)
          .max(3)
          .refine((a) => new Set(a).size === a.length)
          .optional(),
      })
      .strict()
      .parse(req.body);
    return service.update(req.auth!, z.object({ id }).parse(req.params).id, b.enabled, b.roles);
  });
}

export { credentials, token, code, password, email, delegated };
