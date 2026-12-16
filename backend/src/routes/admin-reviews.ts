import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { adminGuard } from '../middleware/admin.js';
import { HttpError } from '../errors.js';

export const page = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(100000).default(0),
  })
  .strict();
const params = z.object({ id: z.string().uuid() });
const reason = z.string().trim().min(5).max(500);
const issue = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('approved'),
      bearer: z.enum(['seller', 'driver', 'platform']),
      reason,
    })
    .strict(),
  z.object({ status: z.literal('rejected'), reason }).strict(),
]);

export async function auditedChange(
  pool: Pool,
  actor: string,
  entity: string,
  id: string,
  action: string,
  change: (c: PoolClient) => Promise<object>,
) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const details = await change(c);
    await c.query(
      'INSERT INTO audit_logs(actor_id,entity_type,entity_id,action,after_data) VALUES($1,$2,$3,$4,$5)',
      [actor, entity, id, action, details],
    );
    await c.query('COMMIT');
    return { id, ...details };
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

export function registerReviews(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  clock: () => number,
) {
  const ops = { preHandler: adminGuard(pool, pepper, clock, ['operations']) };
  const support = { preHandler: adminGuard(pool, pepper, clock, ['support', 'operations']) };
  const sensitive = { preHandler: adminGuard(pool, pepper, clock, [], true) };
  app.get('/admin/orders', support, async (req) => {
    const { limit, offset, status } = page
      .extend({
        status: z.enum(['pending_payment', 'placed', 'completed', 'cancelled']).optional(),
      })
      .parse(req.query);
    return {
      orders: (
        await pool.query(
          `SELECT id,order_no,status,mode,placed_at,created_at,payment_status FROM orders
 WHERE ($3::order_status IS NULL OR status=$3) ORDER BY created_at DESC,id LIMIT $1 OFFSET $2`,
          [limit, offset, status],
        )
      ).rows,
    };
  });
  app.get('/admin/orders/:id', support, async (req) => {
    const { id } = params.parse(req.params);
    const {
      rows: [order],
    } = await pool.query(
      `SELECT id,order_no,status,mode,payment_status,created_at,placed_at,completed_at,cancelled_at,
 ARRAY(SELECT json_build_object('id',so.id,'shopId',shop_id,'status',so.status) FROM shop_orders so WHERE so.order_id=o.id ORDER BY so.id) AS shops
 FROM orders o WHERE id=$1`,
      [id],
    );
    if (!order) throw new HttpError(404, 'Order not found');
    return order;
  });
  app.get('/admin/drivers', ops, async (req) => {
    const { limit, offset, status } = page
      .extend({
        status: z.enum(['pending', 'approved', 'suspended', 'removed']).default('pending'),
      })
      .parse(req.query);
    return {
      drivers: (
        await pool.query(
          `SELECT d.user_id,d.vehicle_type,d.status,d.created_at,
 ARRAY(SELECT doc_type FROM driver_documents WHERE driver_id=d.user_id AND verified_at IS NOT NULL ORDER BY doc_type) AS verified_documents
 FROM driver_profiles d JOIN users u ON u.id=d.user_id WHERE d.status=$3 AND u.is_active AND u.deleted_at IS NULL
 ORDER BY d.created_at,d.user_id LIMIT $1 OFFSET $2`,
          [limit, offset, status],
        )
      ).rows,
    };
  });
  app.get('/admin/issues', support, async (req) => {
    const { limit, offset, status } = page
      .extend({ status: z.enum(['open', 'approved', 'rejected', 'resolved']).default('open') })
      .parse(req.query);
    return {
      issues: (
        await pool.query(
          `SELECT id,order_id,shop_order_id,order_item_id,reason,status,bearer,photo_path IS NOT NULL AS has_photo,created_at,decided_at
 FROM issue_reports WHERE status=$3 ORDER BY created_at,id LIMIT $1 OFFSET $2`,
          [limit, offset, status],
        )
      ).rows,
    };
  });
  app.post('/admin/issues/:id/decision', sensitive, async (req) => {
    const { id } = params.parse(req.params);
    const body = issue.parse(req.body);
    return auditedChange(
      pool,
      req.auth!.userId,
      'issue_report',
      id,
      'admin.issue_decision',
      async (c) => {
        const result = await c.query(
          `UPDATE issue_reports SET status=$2,bearer=$3,decided_by=$4,decided_at=$5
 WHERE id=$1 AND status='open'`,
          [
            id,
            body.status,
            body.status === 'approved' ? body.bearer : null,
            req.auth!.userId,
            new Date(clock()),
          ],
        );
        if (!result.rowCount) throw new HttpError(409, 'Issue unavailable or already reviewed');
        return body;
      },
    );
  });
  app.get('/admin/fines', ops, async (req) => {
    const { limit, offset, status } = page
      .extend({ status: z.enum(['pending', 'approved', 'waived', 'deducted']).default('pending') })
      .parse(req.query);
    return {
      fines: (
        await pool.query(
          `SELECT id,shop_id,shop_order_id,reason,status,amount_paise,seller_explanation,explain_until,admin_remark,reviewed_at
 FROM shop_fines WHERE status=$3 ORDER BY explain_until,id LIMIT $1 OFFSET $2`,
          [limit, offset, status],
        )
      ).rows,
    };
  });
  app.post('/admin/fines/:id/decision', sensitive, async (req) => {
    const { id } = params.parse(req.params);
    const body = z
      .object({ status: z.enum(['approved', 'waived']), reason })
      .strict()
      .parse(req.body);
    return auditedChange(
      pool,
      req.auth!.userId,
      'shop_fine',
      id,
      'admin.fine_decision',
      async (c) => {
        const result = await c.query(
          `UPDATE shop_fines SET status=$2,admin_remark=$3,reviewed_by=$4,reviewed_at=$5
 WHERE id=$1 AND status='pending' AND ($2='waived' OR explain_until<=$5)`,
          [id, body.status, body.reason, req.auth!.userId, new Date(clock())],
        );
        if (!result.rowCount)
          throw new HttpError(409, 'Case unavailable or explanation period still open');
        return body;
      },
    );
  });
}

export { reason, issue };
