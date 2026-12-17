import { onlineSql } from './availability.js';
import type { SettingsService } from '../services/settings.js';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { adminGuard } from '../middleware/admin.js';

export function registerDashboard(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  clock: () => number,
  settings: SettingsService,
) {
  app.get(
    '/admin/dashboard',
    { preHandler: adminGuard(pool, pepper, clock, ['support', 'operations', 'finance']) },
    async (req) => {
      const roles = req.auth!.admin!.roles;
      const operations = roles.includes('super') || roles.includes('operations');
      const finance = roles.includes('super') || roles.includes('finance');
      const support = operations || roles.includes('support');
      const asOf = new Date(clock());
      const maxAge = await settings.getPositiveIntSetting('dispatch.location_max_age_seconds');
      // One snapshot. Date boundaries follow the marketplace timezone, independent of server timezone.
      const {
        rows: [data],
      } = await pool.query(
        `WITH bounds AS (SELECT $1::timestamptz AS stop, $5::timestamptz AS oldest,
 date_trunc('day',$1::timestamptz,'Asia/Kolkata') AS start)
 SELECT
 (SELECT count(*)::int FROM orders WHERE placed_at BETWEEN start AND stop) AS placed,
 (SELECT count(*)::int FROM orders WHERE status='placed') AS active,
 CASE WHEN $2 THEN (SELECT json_build_object('uniqueBuyersToday',count(DISTINCT customer_id)) FROM orders WHERE placed_at BETWEEN start AND stop) END AS customers,
 CASE WHEN $2 THEN (SELECT count(*)::int FROM issue_reports WHERE status='open') END AS issues,
 CASE WHEN $3 THEN json_build_object(
 'shopsPending',(SELECT count(*) FROM shops WHERE onboarding_status='pending_verification'),
 'shopsPaused',(SELECT count(*) FROM shops WHERE failure_paused_at IS NOT NULL),
 'pendingFines',(SELECT count(*) FROM shop_fines WHERE status='pending'),
 'driversPending',(SELECT count(*) FROM driver_profiles WHERE status='pending'),
 'driversOnlineRecent',(SELECT count(*) FROM driver_profiles d JOIN users u ON u.id=d.user_id
 JOIN driver_locations_current l ON l.driver_id=d.user_id JOIN device_sessions ds ON ds.id=l.session_id WHERE ${onlineSql})) END AS operations,
 CASE WHEN $4 THEN json_build_object(
 'grossCapturedTodayPaise',(SELECT coalesce(sum(amount_paise),0)::text FROM payments WHERE captured_at BETWEEN start AND stop AND status IN ('captured','refunded')),
 'pendingRefunds',(SELECT count(*) FROM refunds WHERE status IN ('requested','approved','processing')),
 'failedRefunds',(SELECT count(*) FROM refunds WHERE status='failed'),
 'pendingRefundPaise',(SELECT coalesce(sum(amount_paise),0)::text FROM refunds WHERE status IN ('requested','approved','processing')),
 'readyPayouts',(SELECT count(*) FROM payouts WHERE status='ready')) END AS finance FROM bounds`,
        [asOf, support, operations, finance, new Date(+asOf - maxAge * 1000)],
      );
      return {
        asOf,
        timezone: 'Asia/Kolkata',
        orders: { placedToday: data.placed, active: data.active },
        ...(support ? { customers: data.customers, openIssues: data.issues } : {}),
        ...(operations ? { operations: data.operations } : {}),
        ...(finance ? { finance: data.finance } : {}),
      };
    },
  );
}
