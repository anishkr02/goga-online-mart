import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { adminGuard } from '../middleware/admin.js';
import { HttpError } from '../errors.js';
import { auditedChange, page } from './admin-reviews.js';

const grams = z.number().int().positive().max(2147483647);
export const deliveryRule = z.discriminatedUnion('deliveryClass', [
  z.object({ deliveryClass: z.literal('standard'), defaultWeightG: grams }).strict(),
  z.object({ deliveryClass: z.literal('weight_based'), defaultWeightG: z.null() }).strict(),
  z.object({ deliveryClass: z.literal('special'), defaultWeightG: z.null() }).strict(),
]);
export const ruleChange = z.object({
  expected: deliveryRule, value: deliveryRule, reason: z.string().trim().min(5).max(500),
}).strict();
export const fleetType = z.enum(['bike','cycle','scooty','tum_tum']);
export const capacityChange = z.object({
  expected: grams, value: grams, reason: z.string().trim().min(5).max(500),
}).strict();

const editable = z.enum(['orders.slot_max_days_ahead', 'windows.cutoff_minutes']);
const change = z
  .object({
    expected: z.number().int().positive(),
    value: z.number().int().positive(),
    reason: z.string().trim().min(5).max(500),
  })
  .strict();

export function registerReporting(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  clock: () => number,
) {
  const root = { preHandler: adminGuard(pool, pepper, clock, []) };
  const sensitive = { preHandler: adminGuard(pool, pepper, clock, [], true) };
  const finance = { preHandler: adminGuard(pool, pepper, clock, ['finance']) };
  app.get('/admin/delivery-rules', root, async () => ({
    categories: (await pool.query(`SELECT id,name,delivery_class AS "deliveryClass",
      default_weight_g AS "defaultWeightG" FROM categories ORDER BY name`)).rows,
    vehicles: (await pool.query(`SELECT vehicle_type AS "vehicleType",max_load_g AS "maxLoadG"
      FROM vehicle_config ORDER BY vehicle_type`)).rows,
  }));
  app.patch('/admin/delivery-rules/categories/:id', sensitive, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { expected, value, reason } = ruleChange.parse(req.body);
    return auditedChange(pool, req.auth!.userId, 'category', id, 'admin.delivery_rule_changed', async c => {
      const result = await c.query(`UPDATE categories SET delivery_class=$2, default_weight_g=$3
        WHERE id=$1 AND delivery_class=$4 AND default_weight_g IS NOT DISTINCT FROM $5`,
        [id, value.deliveryClass, value.defaultWeightG, expected.deliveryClass, expected.defaultWeightG]);
      if (!result.rowCount) throw new HttpError(409, 'Reload delivery rules before editing');
      return { previous: expected, value, reason };
    });
  });
  app.patch('/admin/delivery-rules/vehicles/:vehicleType', sensitive, async (req) => {
    const { vehicleType } = z.object({ vehicleType: fleetType }).parse(req.params);
    const { expected, value, reason } = capacityChange.parse(req.body);
    return auditedChange(pool, req.auth!.userId, 'vehicle', vehicleType, 'admin.vehicle_load_changed', async c => {
      const result = await c.query(`UPDATE vehicle_config SET max_load_g=$2
        WHERE vehicle_type=$1 AND max_load_g=$3`, [vehicleType,value,expected]);
      if (!result.rowCount) throw new HttpError(409, 'Reload vehicle limits before editing');
      return { previous: expected, value, reason };
    });
  });
  app.get('/admin/settings', root, async () => {
    const keys = [
      ...editable.options,
      'windows.slots',
      'seller.timeout_minutes',
      'seller.pause_from',
      'seller.fine_from',
      'seller.window_fine_paise',
      'seller.on_demand_fine_paise',
    ];
    return {
      editable: editable.options,
      settings: (
        await pool.query(
          'SELECT key,value,updated_at FROM settings WHERE key=ANY($1::text[]) ORDER BY key',
          [keys],
        )
      ).rows,
    };
  });
  app.patch('/admin/settings/:key', sensitive, async (req) => {
    const { key } = z.object({ key: editable }).parse(req.params);
    const body = change.parse(req.body);
    const bounds = key === 'orders.slot_max_days_ahead' ? ([1, 7] as const) : ([15, 180] as const);
    z.number().min(bounds[0]).max(bounds[1]).parse(body.value);
    return auditedChange(
      pool,
      req.auth!.userId,
      'setting',
      key,
      'admin.setting_changed',
      async (c) => {
        const result = await c.query(
          `UPDATE settings SET value=to_jsonb($2::int),updated_by=$3 WHERE key=$1 AND value=to_jsonb($4::int)`,
          [key, body.value, req.auth!.userId, body.expected],
        );
        if (!result.rowCount) throw new HttpError(409, 'Reload settings before editing');
        return { previous: body.expected, value: body.value, reason: body.reason };
      },
    );
  });
  app.get('/admin/audit', root, async (req) => {
    const { limit, offset } = page.parse(req.query);
    return {
      events: (
        await pool.query(
          'SELECT id,actor_id,action,entity_type,entity_id,created_at FROM audit_logs ORDER BY id DESC LIMIT $1 OFFSET $2',
          [limit, offset],
        )
      ).rows,
    };
  });
  app.get('/admin/reports/daily', finance, async (req) => {
    const { date } = z
      .object({
        date: z
          .string()
          .date()
          .regex(/^20\d\d-/),
      })
      .strict()
      .parse(req.query);
    // Attribute refunds to their original capture cohort, even when completed on a later day.
    const {
      rows: [row],
    } = await pool.query(
      `WITH bounds AS (SELECT $1::date::timestamp AT TIME ZONE 'Asia/Kolkata' AS lo,
 ($1::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata' AS hi),
 captures AS (SELECT p.id,p.amount_paise FROM payments p,bounds WHERE p.captured_at>=lo AND p.captured_at<hi AND p.status IN ('captured','refunded')),
 totals AS (SELECT coalesce(sum(amount_paise),0) gross FROM captures),
 returned AS (SELECT coalesce(sum(r.amount_paise),0) refunded FROM refunds r JOIN captures c ON c.id=r.payment_id WHERE r.status='completed')
 SELECT (SELECT count(*)::int FROM orders,bounds WHERE placed_at>=lo AND placed_at<hi) AS placed,
 (SELECT count(*)::int FROM captures) AS captures,gross::text,refunded::text,(gross-refunded)::text AS net FROM totals,returned`,
      [date],
    );
    return {
      date,
      timezone: 'Asia/Kolkata',
      ordersPlaced: row.placed,
      captureCount: row.captures,
      grossCapturedPaise: row.gross,
      refundedToDatePaise: row.refunded,
      netCollectedPaise: row.net,
    };
  });
  app.get('/admin/refunds', finance, async (req) => {
    const { limit, offset, status } = page
      .extend({
        status: z
          .enum(['requested', 'approved', 'processing', 'completed', 'rejected', 'failed'])
          .optional(),
      })
      .parse(req.query);
    return {
      refunds: (
        await pool.query(
          `SELECT id,order_id,payment_id,amount_paise,reason,status,created_at,updated_at FROM refunds
 WHERE ($3::refund_status IS NULL OR status=$3) ORDER BY created_at DESC,id LIMIT $1 OFFSET $2`,
          [limit, offset, status],
        )
      ).rows,
    };
  });
  app.get('/admin/payouts', finance, async (req) => {
    const { limit, offset, status, kind } = page
      .extend({
        status: z.enum(['draft', 'ready', 'paid', 'failed', 'cancelled']).optional(),
        kind: z.enum(['seller', 'driver']).optional(),
      })
      .parse(req.query);
    return {
      payouts: (
        await pool.query(
          `SELECT id,kind,owner_user_id,cutoff_at,gross_paise,deductions_paise,net_paise,status,paid_at FROM payouts
 WHERE ($3::payout_status IS NULL OR status=$3) AND ($4::payout_kind IS NULL OR kind=$4)
 ORDER BY cutoff_at DESC,id LIMIT $1 OFFSET $2`,
          [limit, offset, status, kind],
        )
      ).rows,
    };
  });
  app.get('/admin/payouts/:id', finance, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { limit, offset } = page.parse(req.query);
    const {
      rows: [payout],
    } = await pool.query(
      `SELECT p.id,kind,owner_user_id,cutoff_at,gross_paise,deductions_paise,net_paise,status,paid_at,
 (SELECT coalesce(sum(amount_paise),0)::text FROM payout_lines WHERE payout_id=p.id) AS lines_total_paise,
 ARRAY(SELECT json_build_object('refType',ref_type,'refId',ref_id,'amountPaise',amount_paise::text)
 FROM payout_lines WHERE payout_id=p.id ORDER BY id LIMIT $2 OFFSET $3) AS lines
 FROM payouts p WHERE p.id=$1`,
      [id, limit, offset],
    );
    if (!payout) throw new HttpError(404, 'Payout not found');
    return payout;
  });
}

export { editable, change };
