import { registerEmergency } from './emergency.js';
import { registerProblems } from './problems.js';
import {currentDocuments} from './availability.js';
import {tripAction} from '../services/arrival.js';
import {deadlineSql} from '../services/dispatch.js';
import { auditedChange } from './admin-reviews.js';
import { reoffer } from '../services/dispatch.js';
import { pickup, customerCode, deliver } from '../services/fulfilment.js';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireRole } from '../middleware/auth.js';
import { adminGuard } from '../middleware/admin.js';
import { assignEscalated, escalatedDrivers, respond, transaction, verifyDriver } from '../services/dispatch.js';

const params = z.object({ id: z.string().uuid() });
export function registerTrips(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  clock: () => number,
  otpKey: string,
) {
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/driver/work') || req.url.startsWith('/admin/dispatch'))
      reply.header('Cache-Control', 'private, no-store');
  });
  registerEmergency(app,pool,pepper,clock);
  registerProblems(app,pool,pepper,clock);
  const driver = { preHandler: createRequireRole(pool, pepper, ['driver'], clock) };
  app.post('/driver/stops/:id/arrive',driver,async req=>tripAction(pool,req.auth!,params.parse(req.params).id,'shop-arrival',clock));
  for(const action of ['check-in','arrive','unavailable','refused'] as const)
   app.post('/driver/trips/:id/'+action,driver,async req=>tripAction(pool,req.auth!,params.parse(req.params).id,action,clock));
  app.post('/driver/trips/:id/release', driver, async (req) =>
    transaction(pool, async (c) => {
      const a = req.auth!;
      const id = params.parse(req.params).id;
      const result = await reoffer(c, id, new Date(clock()), a.userId);
      await verifyDriver(c, a, clock);
      return result;
    }),
  );
  app.post(
    '/admin/dispatch/:id/retry',
    { preHandler: adminGuard(pool, pepper, clock, ['operations']) },
    async (req) => {
      const id = params.parse(req.params).id;
      return auditedChange(pool, req.auth!.userId, 'trip', id, 'admin.dispatch.retry', (c) =>
        reoffer(c, id, new Date(clock())),
      );
    },
  );
  app.post(
    '/orders/:id/delivery-code',
    { preHandler: createRequireRole(pool, pepper, ['customer'], clock) },
    async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      return customerCode(pool, req.auth!.userId, params.parse(req.params).id, clock, otpKey);
    },
  );
  app.post('/driver/trips/:id/deliver', driver, async (req) =>
    deliver(
      pool,
      req.auth!,
      params.parse(req.params).id,
      z
        .object({ code: z.string().regex(/^[0-9]{6}$/) })
        .strict()
        .parse(req.body).code,
      clock,
      otpKey,
    ),
  );
  app.post('/driver/stops/:id/pickup', driver, async (req) =>
    pickup(pool, req.auth!, params.parse(req.params).id, clock),
  );
  app.get('/driver/work', driver, async (req) =>
    transaction(pool, async (c) => {
      const a = req.auth!;
      await verifyDriver(c, a, clock);
      const now = new Date(clock());
      const active =
        (
          await c.query(
            `SELECT t.id,t.status,CASE WHEN t.status='assigned' THEN ${deadlineSql} END AS "respondBy",
 (SELECT arrived_at FROM delivery_attempts WHERE delivery_id=de.id AND status='in_progress') AS "arrivedAt",
 EXISTS(SELECT 1 FROM delivery_attempts WHERE delivery_id=de.id AND attempt_no=de.attempt_no AND reported_at IS NOT NULL) AS reported,t.est_driver_earning_paise AS "payPaise",
 (SELECT json_agg(json_build_object('id',s.id,'kind',s.kind,'lat',s.lat,'lng',s.lng,'ready',
 CASE WHEN s.kind='pickup' THEN so.status='ready_for_pickup' ELSE de.status='on_the_way' END,
 'label',COALESCE(sh.name||' · '||sh.address_text,o.delivery_address_text)) ORDER BY s.seq)
 FROM trip_stops s LEFT JOIN shop_orders so ON so.id=s.shop_order_id LEFT JOIN shops sh ON sh.id=so.shop_id
 WHERE s.trip_id=t.id AND s.completed_at IS NULL AND (so.id IS NULL OR so.status NOT IN ('cancelled','rejected'))) AS stops
 FROM trips t JOIN deliveries de ON de.trip_id=t.id JOIN orders o ON o.id=de.order_id
 WHERE t.driver_id=$1 AND t.status IN ('assigned','in_progress') AND o.status='placed'`,
            [a.userId],
          )
        ).rows[0] ?? null;
      const offers = active
        ? []
        : (
            await c.query(
              `SELECT f.id,f.expires_at AS "expiresAt",t.kind,t.bag_units_total AS bags,t.est_driver_earning_paise AS "payPaise",o.distance_m AS "distanceM"
 FROM trip_offers f JOIN trips t ON t.id=f.trip_id JOIN deliveries de ON de.trip_id=t.id JOIN orders o ON o.id=de.order_id
 JOIN driver_locations_current l ON l.driver_id=f.driver_id
 WHERE f.driver_id=$1 AND ${currentDocuments('f.driver_id','$3')} AND l.session_id=$2 AND l.is_online AND NOT l.is_mock AND l.updated_at<=$3
 AND l.updated_at>$3::timestamptz-(SELECT value::text::integer FROM settings WHERE key='dispatch.location_max_age_seconds')*interval '1 second'
 AND f.status='offered' AND f.expires_at>$3 AND t.status='offered' AND de.status='offered' AND o.status='placed' ORDER BY f.expires_at`,
              [a.userId, a.sessionId, now],
            )
          ).rows;
      const earned = (
        await c.query(
          "SELECT COALESCE(sum(amount_paise),0)::text AS total FROM driver_earnings WHERE driver_id=$1 AND kind='delivery'",
          [a.userId],
        )
      ).rows[0];
      return { active, offers, earnedPaise: earned.total };
    }),
  );
  for (const action of ['accept', 'reject'])
    app.post('/driver/offers/:id/' + action, driver, async (req) =>
      respond(pool, req.auth!, params.parse(req.params).id, action === 'accept', clock),
    );
  const operations = { preHandler: adminGuard(pool, pepper, clock, ['operations']) };
  app.get('/admin/dispatch/:id/drivers', operations, async (req) =>
    transaction(pool, (c) => escalatedDrivers(c, params.parse(req.params).id, new Date(clock()))),
  );
  app.post('/admin/dispatch/:id/assign', operations, async (req) => {
    const { id } = params.parse(req.params);
    const { driverId } = z.object({ driverId: z.string().uuid() }).strict().parse(req.body);
    return auditedChange(pool, req.auth!.userId, 'trip', id, 'admin.dispatch.assign', (c) =>
      assignEscalated(c, id, driverId, clock),
    );
  });
  app.get(
    '/admin/dispatch',
    { preHandler: adminGuard(pool, pepper, clock, ['operations']) },
    async () =>
      (
        await pool.query(`SELECT t.id,de.order_id AS "orderId",t.driver_id AS "driverId",t.status,t.offer_round AS round,t.escalated_at AS "escalatedAt",t.round_until AS "roundUntil"
 FROM trips t JOIN deliveries de ON de.trip_id=t.id WHERE t.status IN ('offered','assigned','in_progress') ORDER BY t.escalated_at NULLS LAST,t.created_at LIMIT 100`)
      ).rows,
  );
}
