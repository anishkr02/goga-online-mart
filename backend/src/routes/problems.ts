import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { adminGuard } from '../middleware/admin.js';
import { createRequireRole } from '../middleware/auth.js';
import { transaction, verifyDriver } from '../services/dispatch.js';
import { auditedChange, page } from './admin-reviews.js';

const listed = ['vehicle_breakdown','accident_medical','wrong_shop_location','shop_closed',
  'shop_refusing_handover','excessive_prep_delay','customer_unreachable','incorrect_address','unsafe_conditions'] as const;
export const problemCategories = [...listed, 'other'] as const;
// Time-critical categories are flagged so operations sees them first.
const urgentCategories = new Set<string>(['accident_medical', 'unsafe_conditions']);
const note = z.string().trim().min(5).max(500);
export const problemBody = z.discriminatedUnion('category', [
  z.object({ category: z.literal('other'), note }).strict(),
  z.object({ category: z.enum(listed), note: note.optional() }).strict()
]);
export const resolveBody = z.object({ status: z.enum(['resolved', 'dismissed']), note }).strict();
export const reportsQuery = page.extend({ status: z.enum(['open', 'resolved', 'dismissed']).default('open') });
const params = z.object({ id: z.string().uuid() });

export function registerProblems(app: FastifyInstance, pool: Pool, pepper: string, clock: () => number) {
  const driver = { preHandler: createRequireRole(pool, pepper, ['driver'], clock) };
  const ops = { preHandler: adminGuard(pool, pepper, clock, ['operations']) };
  app.post('/driver/trips/:id/problems', driver, async (req) => {
    const { id } = params.parse(req.params);
    const body = problemBody.parse(req.body);
    const driverId = req.auth!.userId;
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const trip = await c.query(
        "SELECT id FROM trips WHERE id=$1 AND driver_id=$2 AND status IN ('assigned','in_progress') FOR SHARE", [id, driverId]);
      // Match the release path's trip-before-driver lock order.
      await verifyDriver(c, req.auth!, clock);
      if (!trip.rowCount) throw new HttpError(404, 'Active trip not found');
      const urgent = urgentCategories.has(body.category);
      let report;
      try {
        report = (await c.query(
          `INSERT INTO driver_problem_reports(trip_id,driver_id,category,note,urgent,created_at)
           VALUES($1,$2,$3,$4,$5,$6) RETURNING id,status,urgent,created_at AS "createdAt"`,
          [id, driverId, body.category, body.note ?? null, urgent, new Date(clock())])).rows[0];
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'This problem is already reported on the trip');
        throw e;
      }
      await c.query('INSERT INTO audit_logs(actor_id,entity_type,entity_id,action,after_data) VALUES($1,$2,$3,$4,$5)',
        [driverId, 'trip', id, 'driver.problem_report', { category: body.category, urgent }]);
      await c.query('COMMIT');
      return report;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  });
  app.get('/driver/trips/:id/problems', driver, async (req) => transaction(pool, async c => {
    await verifyDriver(c, req.auth!, clock);
    return { reports: (await c.query(
      `SELECT id,category,note,urgent,status,created_at AS "createdAt",resolved_at AS "resolvedAt"
       FROM driver_problem_reports WHERE trip_id=$1 AND driver_id=$2 ORDER BY created_at DESC,id`,
      [params.parse(req.params).id, req.auth!.userId])).rows };
  }));
  app.get('/admin/problem-reports', ops, async (req) => {
    const { limit, offset, status } = reportsQuery.parse(req.query);
    return {
      reports: (await pool.query(
        `SELECT r.id,r.trip_id AS "tripId",r.driver_id AS "driverId",
           (SELECT d.order_id FROM trip_stops s JOIN deliveries d ON d.id=s.delivery_id
            WHERE s.trip_id=t.id ORDER BY s.seq LIMIT 1) AS "orderId",
           t.status AS "tripStatus",r.category,r.note,r.urgent,r.status,r.created_at AS "createdAt"
         FROM driver_problem_reports r JOIN trips t ON t.id=r.trip_id WHERE r.status=$3
         ORDER BY r.urgent DESC,r.created_at,r.id LIMIT $1 OFFSET $2`, [limit, offset, status])).rows
    };
  });
  app.post('/admin/problem-reports/:id/resolve', ops, async (req) => {
    const { id } = params.parse(req.params);
    const body = resolveBody.parse(req.body);
    return auditedChange(pool, req.auth!.userId, 'problem_report', id, 'admin.problem_report.resolve', async (c) => {
      const done = await c.query(
        `UPDATE driver_problem_reports SET status=$2,resolution_note=$3,resolved_by=$4,resolved_at=$5
         WHERE id=$1 AND status='open'`, [id, body.status, body.note, req.auth!.userId, new Date(clock())]);
      if (!done.rowCount) throw new HttpError(409, 'Report unavailable or already reviewed');
      return body;
    });
  });
}
