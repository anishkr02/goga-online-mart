import {registerVerification} from './verification.js';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { createRequireRole } from '../middleware/auth.js';
import { adminGuard } from '../middleware/admin.js';
import { auditedChange, page } from './admin-reviews.js';
import { transaction, conflict } from '../services/dispatch.js';
import { HttpError } from '../errors.js';
import { pointInPolygon, parseGeoJsonPolygon } from '../pricing/zones.js';
import { SHOP_VISIBLE, PRODUCT_VISIBLE, STOCK } from '../services/catalogue.js';

const params = z.object({ id: z.string().uuid() });
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
export const prefs = z
  .object({
    displayName: text(1, 80),
    language: z.enum(['en', 'hi', 'as']),
    promotions: z.boolean(),
    trackViews: z.boolean(),
  })
  .strict();
export const address = z
  .object({
    label: text(1, 40),
    addressText: text(5, 500),
    landmark: text(0, 120),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    isDefault: z.boolean(),
  })
  .strict();
export const ticket = z
  .object({
    topic: z.enum(['order', 'payment', 'account', 'safety', 'other']),
    message: text(5, 1000),
  })
  .strict();
export const answer = z.object({ response: text(2, 1000) }).strict();
export const collection = z.object({ collection: z.enum(['wishlist', 'later']) }).strict();
export const rating = z
  .object({
    stars: z.number().int().min(1).max(5),
    tags: z.array(text(1, 40)).max(5),
    comment: text(0, 500),
  })
  .strict();
export const explanation = z.object({ explanation: text(5, 500) }).strict();
const ticketFields =
  'id,topic,message,response,created_at AS "createdAt",answered_at AS "answeredAt"';
function found<T>(x: T | undefined) {
  if (!x) throw new HttpError(404, 'Record not found');
  return x;
}
async function lockUser(c: PoolClient, user: string) {
  await c.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user]);
}
export function registerAccounts(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  clock: () => number,
  simulation:boolean,
) {
  const customer = { preHandler: createRequireRole(pool, pepper, ['customer'], clock) };
  const driver = {
    preHandler: [
      createRequireRole(pool, pepper, ['driver'], clock),
      async (req: import('fastify').FastifyRequest) => {
        const a = req.auth!;
        if (
          !(
            await pool.query(
              'SELECT 1 FROM device_sessions WHERE id=$1 AND user_id=$2 AND refresh_hash=$3 AND password_login_at IS NOT NULL AND revoked_at IS NULL AND expires_at>$4',
              [a.sessionId, a.userId, a.tokenHash, new Date(clock())],
            )
          ).rowCount
        )
          throw new HttpError(403, 'Use driver sign-in');
      },
    ],
  };
  registerVerification(app,pool,pepper,clock,driver,simulation);
  const staff = { preHandler: adminGuard(pool, pepper, clock, ['operations', 'support']) };
  app.addHook('onRequest', async (req, reply) => {
    if (/^\/(customer|account|driver|admin)\//.test(req.url))
      reply.header('Cache-Control', 'private, no-store');
  });
  app.get('/account/profile', customer, async (req) =>
    found(
      (
        await pool.query(
          `SELECT u.id,u.phone,u.email,u.email_verified_at IS NOT NULL AS "emailVerified",
 COALESCE(p.display_name,u.full_name,'') AS "displayName",COALESCE(p.language,'en') AS language,COALESCE(p.promotions,false) AS promotions,
 COALESCE(p.track_views,false) AS "trackViews",u.created_at AS "joinedAt" FROM users u LEFT JOIN account_preferences p ON p.user_id=u.id WHERE u.id=$1`,
          [req.auth!.userId],
        )
      ).rows[0],
    ),
  );
  app.put('/account/profile', customer, async (req) =>
    transaction(pool, async (c) => {
      const a = req.auth!.userId,
        b = prefs.parse(req.body);
      await lockUser(c, a);
      await c.query(
        `INSERT INTO account_preferences(user_id,display_name,language,promotions,track_views) VALUES($1,$2,$3,$4,$5)
 ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,language=excluded.language,promotions=excluded.promotions,track_views=excluded.track_views,updated_at=now()`,
        [a, b.displayName, b.language, b.promotions, b.trackViews],
      );
      if (!b.trackViews) await c.query('DELETE FROM recent_views WHERE user_id=$1', [a]);
      return { ok: true };
    }),
  );
  app.get(
    '/account/sessions',
    customer,
    async (req) =>
      (
        await pool.query(
          `SELECT id,id=$2 AS current,last_seen_at AS "lastSeen",expires_at AS "expiresAt" FROM device_sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>$3 ORDER BY last_seen_at DESC`,
          [req.auth!.userId, req.auth!.sessionId, new Date(clock())],
        )
      ).rows,
  );
  app.delete('/account/sessions/:id', customer, async (req) => {
    const a = req.auth!;
    found(
      (
        await pool.query(
          'UPDATE device_sessions SET revoked_at=$4 WHERE id=$1 AND user_id=$2 AND id<>$3 AND revoked_at IS NULL RETURNING id',
          [params.parse(req.params).id, a.userId, a.sessionId, new Date(clock())],
        )
      ).rows[0],
    );
    return { ok: true };
  });
  for (const role of ['customer', 'driver'] as const) {
    const guard = role === 'driver' ? driver : customer;
    app.get(
      '/' + role + '/support',
      guard,
      async (req) =>
        (
          await pool.query(
            'SELECT ' +
              ticketFields +
              ' FROM support_requests WHERE user_id=$1 AND audience=$2 ORDER BY created_at DESC LIMIT 50',
            [req.auth!.userId, role],
          )
        ).rows,
    );
    app.post('/' + role + '/support', guard, async (req) => {
      const b = ticket.parse(req.body);
      return (
        await pool.query(
          'INSERT INTO support_requests(user_id,audience,topic,message) VALUES($1,$2,$3,$4) RETURNING id',
          [req.auth!.userId, role, b.topic, b.message],
        )
      ).rows[0];
    });
  }
  app.get(
    '/admin/support',
    staff,
    async () =>
      (
        await pool.query(
          'SELECT audience,' +
            ticketFields +
            ' FROM support_requests WHERE answered_at IS NULL ORDER BY created_at LIMIT 100',
        )
      ).rows,
  );
  app.post('/admin/support/:id/answer', staff, async (req) => {
    const id = params.parse(req.params).id,
      actor = req.auth!.userId,
      b = answer.parse(req.body);
    return auditedChange(pool, actor, 'support_request', id, 'admin.support.answer', async (c) => {
      found(
        (
          await c.query(
            'UPDATE support_requests SET response=$2,answered_by=$3,answered_at=$4 WHERE id=$1 AND answered_at IS NULL RETURNING id',
            [id, b.response, actor, new Date(clock())],
          )
        ).rows[0],
      );
      return { ok: true };
    });
  });
  app.get(
    '/customer/addresses',
    customer,
    async (req) =>
      (
        await pool.query(
          `SELECT id,COALESCE(label,'') AS label,address_text AS "addressText",COALESCE(landmark,'') AS landmark,lat,lng,is_default AS "isDefault" FROM addresses WHERE user_id=$1 ORDER BY is_default DESC,updated_at DESC`,
          [req.auth!.userId],
        )
      ).rows,
  );
  for (const method of ['post', 'put'] as const)
    app[method](
      method === 'post' ? '/customer/addresses' : '/customer/addresses/:id',
      customer,
      async (req) =>
        transaction(pool, async (c) => {
          const a = req.auth!.userId,
            b = address.parse(req.body);
          await lockUser(c, a);
          const zones = await c.query(
            'SELECT id,polygon FROM zones WHERE is_active ORDER BY is_town_core DESC,id',
          );
          const zone = zones.rows.find((r) => pointInPolygon(b, parseGeoJsonPolygon(r.polygon)));
          if (!zone) conflict('This pin is outside the delivery area.');
          if (b.isDefault)
            await c.query('UPDATE addresses SET is_default=false WHERE user_id=$1 AND is_default', [
              a,
            ]);
          const args = [a, b.label, b.addressText, b.landmark, b.lat, b.lng, b.isDefault, zone.id];
          return found(
            (method === 'post'
              ? await c.query(
                  'INSERT INTO addresses(user_id,label,address_text,landmark,lat,lng,is_default,zone_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
                  args,
                )
              : await c.query(
                  'UPDATE addresses SET label=$2,address_text=$3,landmark=$4,lat=$5,lng=$6,is_default=$7,zone_id=$8 WHERE id=$9 AND user_id=$1 RETURNING id',
                  [...args, params.parse(req.params).id],
                )
            ).rows[0],
          );
        }),
    );
  app.delete('/customer/addresses/:id', customer, async (req) => {
    found(
      (
        await pool.query('DELETE FROM addresses WHERE id=$1 AND user_id=$2 RETURNING id', [
          params.parse(req.params).id,
          req.auth!.userId,
        ])
      ).rows[0],
    );
    return { ok: true };
  });
  const visible = `FROM products p JOIN shops s ON s.id=p.shop_id LEFT JOIN inventory i ON i.product_id=p.id WHERE ${SHOP_VISIBLE} AND ${PRODUCT_VISIBLE}`;
  const card = `p.id,p.name,p.image_url AS "imageUrl",s.name AS shop,p.price_paise AS "pricePaise",${STOCK} AS stock`;
  app.get('/customer/saved', customer, async (req) => {
    const args = [req.auth!.userId];
    const products = (
      await pool.query(
        `SELECT ${card},m.collection FROM saved_products m JOIN products p ON p.id=m.product_id JOIN shops s ON s.id=p.shop_id LEFT JOIN inventory i ON i.product_id=p.id WHERE m.user_id=$1 AND ${SHOP_VISIBLE} AND ${PRODUCT_VISIBLE} ORDER BY m.created_at DESC`,
        args,
      )
    ).rows;
    const shops = (
      await pool.query(
        `SELECT s.id,s.name,s.is_open AS "isOpen" FROM favourite_shops f JOIN shops s ON s.id=f.shop_id WHERE f.user_id=$1 AND ${SHOP_VISIBLE} ORDER BY f.created_at DESC`,
        args,
      )
    ).rows;
    const recent = (
      await pool.query(
        `SELECT ${card} FROM recent_views m JOIN products p ON p.id=m.product_id JOIN shops s ON s.id=p.shop_id LEFT JOIN inventory i ON i.product_id=p.id WHERE m.user_id=$1 AND ${SHOP_VISIBLE} AND ${PRODUCT_VISIBLE} ORDER BY m.viewed_at DESC LIMIT 30`,
        args,
      )
    ).rows;
    return { products, shops, recent };
  });
  app.put('/customer/saved/:id', customer, async (req) => {
    const a = req.auth!.userId,
      id = params.parse(req.params).id,
      b = collection.parse(req.body);
    found((await pool.query(`SELECT p.id ${visible} AND p.id=$1`, [id])).rows[0]);
    await pool.query(
      'INSERT INTO saved_products(user_id,product_id,collection) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [a, id, b.collection],
    );
    return { ok: true };
  });
  app.delete('/customer/saved/:id', customer, async (req) => {
    await pool.query(
      'DELETE FROM saved_products WHERE user_id=$1 AND product_id=$2 AND collection=$3',
      [req.auth!.userId, params.parse(req.params).id, collection.parse(req.query).collection],
    );
    return { ok: true };
  });
  app.put('/customer/favourites/:id', customer, async (req) => {
    const id = params.parse(req.params).id;
    found(
      (await pool.query(`SELECT id FROM shops s WHERE id=$1 AND ${SHOP_VISIBLE}`, [id])).rows[0],
    );
    await pool.query(
      'INSERT INTO favourite_shops(user_id,shop_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [req.auth!.userId, id],
    );
    return { ok: true };
  });
  app.delete('/customer/favourites/:id', customer, async (req) => {
    await pool.query('DELETE FROM favourite_shops WHERE user_id=$1 AND shop_id=$2', [
      req.auth!.userId,
      params.parse(req.params).id,
    ]);
    return { ok: true };
  });
  app.put('/customer/recent/:id', customer, async (req) =>
    transaction(pool, async (c) => {
      const a = req.auth!.userId,
        id = params.parse(req.params).id;
      await lockUser(c, a);
      if (
        !(await c.query('SELECT 1 FROM account_preferences WHERE user_id=$1 AND track_views', [a]))
          .rowCount
      )
        conflict('Recently viewed is turned off.');
      found((await c.query(`SELECT p.id ${visible} AND p.id=$1`, [id])).rows[0]);
      await c.query(
        'INSERT INTO recent_views(user_id,product_id) VALUES($1,$2) ON CONFLICT(user_id,product_id) DO UPDATE SET viewed_at=now()',
        [a, id],
      );
      await c.query(
        'DELETE FROM recent_views WHERE user_id=$1 AND product_id IN (SELECT product_id FROM recent_views WHERE user_id=$1 ORDER BY viewed_at DESC OFFSET 30)',
        [a],
      );
      return { ok: true };
    }),
  );
  app.delete('/customer/recent', customer, async (req) => {
    await pool.query('DELETE FROM recent_views WHERE user_id=$1', [req.auth!.userId]);
    return { ok: true };
  });
  app.get('/customer/orders', customer, async (req) => {
    const { limit, offset } = page.parse(req.query);
    return (
      await pool.query(
        `SELECT o.id,o.order_no::text AS number,o.created_at AS "createdAt",o.status,o.payment_status AS "paymentStatus",o.mode,
 o.total_payable_paise AS total,de.status AS delivery,o.slot_start AS "slotStart",o.slot_end AS "slotEnd",
 COALESCE(de.status='on_the_way' AND o.status='placed',false) AS "canShowCode",
 COALESCE((SELECT json_agg(json_build_object('name',s.name,'status',so.status,'id',so.id,'items',
 (SELECT json_agg(json_build_object('id',i.product_id,'name',i.name_snapshot,'qty',i.qty,'total',i.line_total_paise::text)) FROM order_items i WHERE i.shop_order_id=so.id)))
 FROM shop_orders so JOIN shops s ON s.id=so.shop_id WHERE so.order_id=o.id),'[]') shops,
 COALESCE((SELECT json_agg(json_build_object('amount',r.amount_paise::text,'status',r.status,'reason',r.reason)) FROM refunds r WHERE r.order_id=o.id),'[]') refunds,
 (SELECT stars FROM delivery_feedback WHERE delivery_id=de.id) stars
 FROM orders o LEFT JOIN deliveries de ON de.order_id=o.id WHERE o.customer_id=$1 ORDER BY o.created_at DESC,o.id LIMIT $2 OFFSET $3`,
        [req.auth!.userId, limit, offset],
      )
    ).rows;
  });
  app.post('/customer/orders/:id/feedback', customer, async (req) =>
    transaction(pool, async (c) => {
      const b = rating.parse(req.body),
        user = req.auth!.userId;
      if (b.stars <= 2 && !b.tags.length)
        throw new HttpError(400, 'Choose a reason for a low rating.');
      const de = found(
        (
          await c.query(
            `SELECT de.id,t.driver_id FROM deliveries de JOIN orders o ON o.id=de.order_id JOIN trips t ON t.id=de.trip_id WHERE o.id=$1 AND o.customer_id=$2 AND de.status='delivered'`,
            [params.parse(req.params).id, user],
          )
        ).rows[0],
      );
      await c.query('SELECT user_id FROM driver_profiles WHERE user_id=$1 FOR UPDATE', [
        de.driver_id,
      ]);
      if (
        !(
          await c.query(
            'INSERT INTO delivery_feedback(delivery_id,customer_id,stars,tags,comment) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
            [de.id, user, b.stars, b.tags, b.comment],
          )
        ).rowCount
      )
        conflict('Already rated');
      await c.query(
        `UPDATE driver_profiles SET (rating_avg,rating_count)=(SELECT round(avg(f.stars),2),count(*) FROM delivery_feedback f JOIN deliveries de ON de.id=f.delivery_id JOIN trips t ON t.id=de.trip_id WHERE t.driver_id=$1) WHERE user_id=$1`,
        [de.driver_id],
      );
      return { ok: true };
    }),
  );
  app.get('/customer/rewards', customer, async (req) => {
    const args = [req.auth!.userId];
    return {
      progress: (
        await pool.query(
          'SELECT mode,delivered_count AS count FROM reward_counters WHERE customer_id=$1',
          args,
        )
      ).rows,
      rewards: (
        await pool.query(
          'SELECT id,mode,status,expires_at AS "expiresAt" FROM rewards WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 50',
          args,
        )
      ).rows,
      issues: (
        await pool.query(
          'SELECT id,order_id AS "orderId",reason,status,created_at AS "createdAt" FROM issue_reports WHERE reporter_id=$1 ORDER BY created_at DESC LIMIT 50',
          args,
        )
      ).rows,
    };
  });
  app.get('/driver/dashboard', driver, async (req) => {
    const args = [req.auth!.userId];
    const profile = found(
      (
        await pool.query(
          `SELECT u.full_name AS name,u.phone,u.email,u.email_verified_at IS NOT NULL AS "emailVerified",d.vehicle_type AS vehicle,d.vehicle_number AS registration,d.bag_capacity_units AS capacity,d.status,d.rating_avg::text AS rating,d.rating_count AS ratings,d.lower_priority_until AS "lowerPriorityUntil",
 (SELECT count(*)::int FROM trips WHERE driver_id=d.user_id AND status='completed') completed,
 (SELECT count(*)::int FROM trips WHERE driver_id=d.user_id AND cancel_counts_against_driver AND cancelled_at>$2::timestamptz-interval '7 days') cancellations
 FROM driver_profiles d JOIN users u ON u.id=d.user_id WHERE d.user_id=$1`,
          [...args, new Date(clock())],
        )
      ).rows[0],
    );
    const totals = (
      await pool.query(
        `SELECT COALESCE(sum(amount_paise) FILTER(WHERE timezone('Asia/Kolkata',created_at)::date=timezone('Asia/Kolkata',$2::timestamptz)::date),0)::text AS today,
 COALESCE(sum(amount_paise) FILTER(WHERE created_at>=$2::timestamptz-interval '7 days'),0)::text AS week,COALESCE(sum(amount_paise) FILTER(WHERE payout_id IS NULL),0)::text AS unbatched,COALESCE(sum(amount_paise),0)::text AS lifetime FROM driver_earnings WHERE driver_id=$1`,
        [...args, new Date(clock())],
      )
    ).rows[0];
    const documents = (
      await pool.query(
        'SELECT doc_type AS type,verified_at AS "verifiedAt" FROM driver_documents WHERE driver_id=$1 ORDER BY created_at DESC',
        args,
      )
    ).rows;
    const payouts = (
      await pool.query(
        `SELECT p.id,p.status,p.simulated,p.net_paise AS net,p.gross_paise AS gross,p.deductions_paise AS deductions,p.paid_at AS "paidAt",p.cutoff_at AS cutoff,p.due_at AS due,
 CASE WHEN p.simulated THEN p.utr_ref END AS reference,
 ARRAY(SELECT json_build_object('id',e.id,'trip',e.trip_id,'kind',e.kind,'amount',l.amount_paise::text,'at',e.created_at)
 FROM payout_lines l JOIN driver_earnings e ON l.ref_type='driver_earning' AND l.ref_id=e.id AND e.payout_id=p.id
 WHERE l.payout_id=p.id AND e.driver_id=$1 ORDER BY e.created_at,e.id) AS lines
 FROM payouts p WHERE owner_user_id=$1 AND p.kind='driver' ORDER BY p.created_at DESC LIMIT 25`,
        args,
      )
    ).rows;
    const penalties = (
      await pool.query(
        'SELECT id,status,amount_paise AS amount,driver_explanation AS explanation,created_at AS "createdAt" FROM driver_penalties WHERE driver_id=$1 ORDER BY created_at DESC LIMIT 50',
        args,
      )
    ).rows;
    const ledger = (
      await pool.query(
        'SELECT id,amount_paise AS amount,kind,created_at AS "createdAt" FROM driver_earnings WHERE driver_id=$1 ORDER BY created_at DESC LIMIT 30',
        args,
      )
    ).rows;
    return { profile, totals, documents, payouts, penalties, ledger };
  });
  app.get('/driver/history', driver, async (req) => {
    const { limit, offset } = page.parse(req.query);
    return (
      await pool.query(
        `SELECT t.id,t.kind,t.status,t.assigned_at AS "assignedAt",t.completed_at AS "completedAt",t.cancel_reason AS reason,t.bag_units_total AS bags,
 COALESCE((SELECT sum(amount_paise) FROM driver_earnings WHERE trip_id=t.id AND driver_id=$1),0)::text AS earned
 FROM trips t WHERE t.driver_id=$1 ORDER BY t.created_at DESC,t.id LIMIT $2 OFFSET $3`,
        [req.auth!.userId, limit, offset],
      )
    ).rows;
  });
  app.post('/driver/penalties/:id/explain', driver, async (req) => {
    found(
      (
        await pool.query(
          `UPDATE driver_penalties SET driver_explanation=$3,status='explained' WHERE driver_id=$1 AND id=$2 AND status='proposed' RETURNING id`,
          [req.auth!.userId, params.parse(req.params).id, explanation.parse(req.body).explanation],
        )
      ).rows[0],
    );
    return { ok: true };
  });
}
