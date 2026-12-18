import { adminGuard } from '../middleware/admin.js';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireRole } from '../middleware/auth.js';
import type { SellerOrders } from '../services/seller-orders.js';
export function registerSellerOrders(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  now: () => number,
  service: SellerOrders,
) {
  const guard = (role: 'customer') => ({
    preHandler: [createRequireRole(pool, pepper, [role], now)],
  });
  const params = z.object({ id: z.string().uuid() });
  const rejection = z.object({ reason: z.string().trim().min(1).max(300) }).strict();
  app.get('/seller/orders', guard('customer'), async (req) => service.list(req.auth!.userId));
  for (const action of ['accept', 'ready', 'reject', 'cancel'] as const) {
    app.post('/seller/orders/:id/' + action, guard('customer'), async (req) => {
      const { id } = params.parse(req.params);
      const reason =
        action === 'reject' || action === 'cancel' ? rejection.parse(req.body).reason : undefined;
      return service.change(req.auth!.userId, id, action, reason,
        action==='accept' ? z.object({prepMinutes:z.number().int().min(0).max(20).optional()}).strict().parse(req.body ?? {}).prepMinutes : undefined);
    });
  }
  app.post('/admin/shops/:id/reopen', { preHandler: [adminGuard(pool, pepper, now, ['operations'])] }, async (req) =>
    service.reopen(req.auth!.userId, params.parse(req.params).id),
  );

  app.post('/admin/shop-orders/:id/exempt', { preHandler: [adminGuard(pool, pepper, now, [], true)] }, async (req) =>
    service.exempt(req.auth!.userId, params.parse(req.params).id, rejection.parse(req.body).reason),
  );
  app.post('/seller/orders/:id/explain', guard('customer'), async (req) =>
    service.explain(
      req.auth!.userId,
      params.parse(req.params).id,
      rejection.parse(req.body).reason,
    ),
  );
  app.get(
    '/seller/fines',
    guard('customer'),
    async (req) =>
      (
        await pool.query(
          `SELECT f.shop_order_id,f.shop_id,f.amount_paise,f.status,f.reason,f.explain_until,f.seller_explanation
 FROM shop_fines f JOIN shop_members m ON f.shop_id=m.shop_id WHERE m.is_active AND m.user_id=$1 AND m.member_role IN ('owner','manager') ORDER BY f.created_at DESC`,
          [req.auth!.userId],
        )
      ).rows,
  );
}
