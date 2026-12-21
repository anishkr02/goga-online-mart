import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../errors.js';
import { parsePricingRules } from '../pricing/rules.js';
import { driverEarningPaise } from '../pricing/fees.js';
import { StraightLineProvider } from '../pricing/distance.js';
import type { AuthContext } from '../middleware/auth.js';
import { planLoad, type LoadProduct } from './delivery-load.js';
import { onlineSql } from '../routes/availability.js';

export async function transaction<T>(pool: Pool, work: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const result = await work(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
export function conflict(message = 'Trip no longer available'): never {
  throw new HttpError(409, message);
}
const distance = new StraightLineProvider(1.3);
const paid = "o.status='placed' AND o.payment_status IN ('paid','partially_refunded')";
async function policy(c: PoolClient) {
  const rows = (await c.query("SELECT key,value FROM settings WHERE key LIKE 'dispatch.%'")).rows;
  return (key: string): number => {
    const n = rows.find((r) => r.key === 'dispatch.' + key)?.value;
    if (!Number.isSafeInteger(n) || n <= 0) throw Error('Invalid dispatch setting ' + key);
    return n;
  };
}
// Pre-migration paid orders have no snapshot. Never invent a grocery weight.
// Resolve them from the catalogue once sellers supply the missing measurements.
async function resolveLegacyLoad(c: PoolClient, trip: string, persist: boolean) {
  const legacy = (await c.query(
    `SELECT o.id FROM orders o JOIN deliveries d ON d.order_id=o.id
     WHERE d.trip_id=$1 AND o.load_snapshot IS NULL ${persist ? 'FOR UPDATE OF o' : ''}`, [trip])).rows[0];
  if (!legacy) return;
  const {rows} = await c.query<LoadProduct & {qty:number}>(
    `SELECT p.id,p.packed_weight_g,p.handling,cat.delivery_class,cat.default_weight_g,i.qty
     FROM order_items i JOIN shop_orders s ON s.id=i.shop_order_id
     JOIN products p ON p.id=i.product_id JOIN categories cat ON cat.id=p.category_id
     WHERE s.order_id=$1 AND s.status NOT IN ('cancelled','rejected')
     ORDER BY p.id ${persist ? 'FOR SHARE OF p,cat' : ''}`, [legacy.id]);
  if (!rows.length || rows.some(p => p.handling || p.delivery_class==='special' ||
      (!p.packed_weight_g && !p.default_weight_g))) return;
  const fleet = await c.query('SELECT vehicle_type,max_load_g FROM vehicle_config WHERE max_load_g IS NOT NULL');
  const load = planLoad(rows.map(product => ({product,qty:product.qty})),fleet.rows);
  if (persist && load.checkoutAllowed) {
    await c.query('UPDATE orders SET load_snapshot=$2 WHERE id=$1 AND load_snapshot IS NULL',
      [legacy.id,load]);
  }
  return load;
}

async function eligible(
  c: PoolClient,
  trip: string,
  round: number,
  now: Date,
  n: (key: string) => number,
  auth?: AuthContext,
  persist = true,
) {
  const stops = (
    await c.query(
      `SELECT s.lat,s.lng FROM trip_stops s LEFT JOIN shop_orders so ON so.id=s.shop_order_id
 WHERE s.trip_id=$1 AND (so.status IS NULL OR so.status NOT IN ('rejected','cancelled')) ORDER BY seq`,
      [trip],
    )
  ).rows;
  if (stops.length < 2) return [];
  const legacy = await resolveLegacyLoad(c, trip, persist);
  let metres = 0;
  for (let i = 1; i < stops.length; i++)
    metres += (await distance.distance(stops[i - 1], stops[i])).meters;
  const drivers = await c.query(
    `WITH bounds AS (SELECT $2::timestamptz AS stop,$3::timestamptz AS oldest)
 SELECT d.user_id,u.full_name,l.lat,l.lng,v.max_trip_m,COALESCE(d.lower_priority_until>stop,false) AS delayed FROM driver_profiles d JOIN users u ON u.id=d.user_id
 JOIN driver_locations_current l ON l.driver_id=d.user_id JOIN device_sessions ds ON ds.id=l.session_id
 JOIN vehicle_config v ON v.vehicle_type=d.vehicle_type JOIN trips t ON t.id=$1 JOIN deliveries de ON de.trip_id=t.id
 JOIN orders o ON o.id=de.order_id CROSS JOIN bounds WHERE ${onlineSql}
 AND d.user_id<>o.customer_id AND d.bag_capacity_units>=t.bag_units_total
 AND COALESCE(o.load_snapshot,$6::jsonb)->>'status'='single_trip'
 AND v.max_load_g >= (COALESCE(o.load_snapshot,$6::jsonb)->>'totalGrams')::bigint
 AND ($4::uuid IS NULL OR (ds.id=$4 AND ds.refresh_hash=$5))
 AND NOT EXISTS(SELECT FROM trip_stops prev JOIN trips old ON old.id=prev.trip_id WHERE prev.delivery_id=de.id AND old.status='cancelled' AND old.cancel_reason IS DISTINCT FROM 'Shop wait exceeded' AND old.driver_id=d.user_id)
 AND NOT EXISTS(SELECT FROM trips busy WHERE busy.driver_id=d.user_id AND busy.status IN ('assigned','in_progress'))
 AND NOT EXISTS(SELECT FROM trip_offers f WHERE f.trip_id=t.id AND f.driver_id=d.user_id AND f.status='rejected')
 ORDER BY d.user_id ${auth ? 'FOR UPDATE OF l' : ''}`,
    [
      trip,
      now,
      new Date(+now - n('location_max_age_seconds') * 1000),
      auth?.sessionId,
      auth?.tokenHash,
      legacy ?? null,
    ],
  );
  const radius = n(round === 1 ? 'radius_m' : 'wide_radius_m');
  const candidates = [];
  for (const d of drivers.rows) {
    const approach = (await distance.distance(d, stops[0])).meters;
    if (approach <= radius && (d.max_trip_m == null || approach + metres <= d.max_trip_m))
      candidates.push({ id: d.user_id as string, name: d.full_name as string | null, approach, delayed:Number(d.delayed) });
  }
  return candidates.sort((a, b) => a.delayed-b.delayed || a.approach - b.approach);
}

// Operations may choose a driver only after the automatic search has ended.
export async function escalatedDrivers(c: PoolClient, trip: string, now: Date) {
  const open = await c.query(
    `SELECT 1 FROM trips t JOIN deliveries de ON de.trip_id=t.id JOIN orders o ON o.id=de.order_id
     WHERE t.id=$1 AND t.status='offered' AND t.escalated_at IS NOT NULL
       AND de.status='offered' AND ${paid} AND (o.slot_end IS NULL OR o.slot_end>$2)`,
    [trip, now],
  );
  if (!open.rowCount) conflict('Search still running, already assigned or delivery window closed.');
  const candidates = await eligible(c, trip, 2, now, await policy(c), undefined, false);
  return candidates.map(({ id, name, approach }) => ({ id, name, metres: Math.round(approach) }));
}

export async function assignEscalated(c: PoolClient, trip: string, driverId: string, clock: () => number) {
  const order = await c.query(
    `SELECT o.id FROM orders o JOIN deliveries de ON de.order_id=o.id
     WHERE de.trip_id=$1 AND ${paid} FOR UPDATE OF o`,
    [trip],
  );
  if (!order.rowCount) conflict();
  await c.query('SELECT user_id FROM driver_profiles WHERE user_id=$1 FOR UPDATE', [driverId]);
  await c.query('SELECT driver_id FROM driver_locations_current WHERE driver_id=$1 FOR UPDATE', [driverId]);
  const now = new Date(clock());
  await resolveLegacyLoad(c, trip, true);
  const candidates = await escalatedDrivers(c, trip, now);
  if (!candidates.some((d) => d.id === driverId)) conflict('Driver unavailable. Refresh the list.');
  const changed = await c.query(
    `UPDATE trips SET status='assigned',driver_id=$2,assigned_at=$3,last_response_at=$3,escalated_at=NULL
     WHERE id=$1 AND status='offered' AND driver_id IS NULL AND escalated_at IS NOT NULL`,
    [trip, driverId, now],
  );
  if (!changed.rowCount) conflict();
  await c.query("UPDATE deliveries SET status='assigned' WHERE trip_id=$1", [trip]);
  await c.query("UPDATE trip_offers SET status='withdrawn' WHERE trip_id=$1 AND status IN ('offered','seen')", [trip]);
  return { driverId };
}

// A single order lock serializes seller decisions, refunds, dispatch and pickup.
export async function dispatch(pool: Pool, clock = Date.now) {
  await releaseWaitingDrivers(pool,clock);
  await checkMissedResponses(pool,clock);
  await pool.query(
    "UPDATE trip_offers f SET status='expired' WHERE f.status IN ('offered','seen') AND f.expires_at<=$1 AND EXISTS(SELECT FROM deliveries de JOIN orders o ON o.id=de.order_id WHERE de.trip_id=f.trip_id AND o.slot_end<=$1)",
    [new Date(clock())],
  );
  await pool.query(
    "UPDATE trips t SET escalated_at=$1 FROM deliveries de JOIN orders o ON o.id=de.order_id WHERE t.id=de.trip_id AND t.status='offered' AND t.escalated_at IS NULL AND o.slot_end<=$1",
    [new Date(clock())],
  );
  const pending = await pool.query(
    `SELECT o.id FROM orders o LEFT JOIN deliveries de ON de.order_id=o.id
 LEFT JOIN trips t ON t.id=de.trip_id WHERE ${paid}
 AND (o.mode='on_demand' OR (o.slot_start <= $1::timestamptz+interval '30 minutes' AND o.slot_end>$1))
 AND (de.id IS NULL OR de.status='pending_dispatch' OR (de.status='offered' AND t.status='offered' AND t.escalated_at IS NULL))
 AND EXISTS(SELECT FROM shop_orders WHERE order_id=o.id AND status IN ('awaiting_shop','accepted','ready_for_pickup'))
 AND (o.mode='on_demand' OR NOT EXISTS(SELECT FROM shop_orders WHERE order_id=o.id AND status IN ('awaiting_shop','accepted')))
 ORDER BY o.placed_at`,
    [new Date(clock())],
  );
  for (const { id } of pending.rows)
    await transaction(pool, async (c) => {
      const o = (
        await c.query(
          `SELECT o.*,p.rules FROM orders o JOIN pricing_rules p ON p.version=o.rule_version WHERE o.id=$1 AND ${paid} FOR UPDATE OF o SKIP LOCKED`,
          [id],
        )
      ).rows[0];
      if (!o) return;
      const now = new Date(clock());
      if (o.mode === 'window' && (+o.slot_start > +now + 1800000 || +o.slot_end <= +now)) return;
      const shops = (
        await c.query(
          `SELECT so.id,so.status,so.accepted_at,so.prep_minutes,so.wait_flagged_at,so.ready_at,s.lat,s.lng FROM shop_orders so JOIN shops s ON s.id=so.shop_id WHERE so.order_id=$1 AND so.status NOT IN ('rejected','cancelled') ORDER BY so.id`,
          [id],
        )
      ).rows;
      if (
        !shops.length ||
        shops.some(
          (s) =>
            s.status !== 'ready_for_pickup' && !(o.mode === 'on_demand' && s.status==='accepted'),
        )
      )
        return;
      let t = (
        await c.query(
          'SELECT t.*,de.id AS delivery_id,de.attempt_no,de.status AS delivery FROM deliveries de LEFT JOIN trips t ON t.id=de.trip_id WHERE de.order_id=$1',
          [id],
        )
      ).rows[0];
      const n = await policy(c);
      const opens = o.mode==='window' ? now : new Date(Math.max(
        Number(o.last_shop_removed_at ?? 0),
        ...shops.map(s => {
        if (s.status==='accepted' && (+now >= +s.accepted_at+1200000 || s.wait_flagged_at)) return Infinity;
        if (s.wait_flagged_at || t?.attempt_no===2) return +s.ready_at;
        const delay = s.prep_minutes > n('on_demand_prep_guard_minutes') ? Math.max(0,s.prep_minutes-8) : 0;
        const eta = +s.accepted_at + delay*60000;
        return s.ready_at ? Math.min(eta,+s.ready_at) : eta;
      })));
      if(!Number.isFinite(+opens) || opens>now) return;
      const start = t && t.created_at>opens ? t.created_at : opens;
      if (!t || t.delivery==='pending_dispatch') {
        const bags = 1; // One order. Weight, not shop count, determines vehicle eligibility.
        const retry=t?.delivery_id;
        const pay = driverEarningPaise(parsePricingRules(o.rules), Number(o.delivery_fee_paise));
        t = (
          await c.query(
            `INSERT INTO trips(kind,status,zone_id,bag_units_total,est_driver_earning_paise,created_at) VALUES($1,'offered',$2,$3,$4,$5) RETURNING *`,
            [o.mode, o.zone_id, bags, pay, now],
          )
        ).rows[0];
        const de = retry ? (await c.query(`UPDATE deliveries SET trip_id=$2,status='offered',bag_units=$3
          WHERE id=$1 AND status='pending_dispatch' RETURNING id`,[retry,t.id,bags])).rows[0] : (
          await c.query(
            `INSERT INTO deliveries(order_id,trip_id,mode,status,full_fee_paise,driver_earning_paise,bag_units,is_hot_food)
 VALUES($1,$2,$3,'offered',$4,$5,$6,$7) RETURNING id`,
            [id, t.id, o.mode, o.delivery_fee_paise, pay, bags, o.has_hot_food],
          )
        ).rows[0];
        let seq = 1;
        for (const s of shops)
          await c.query(
            "INSERT INTO trip_stops(trip_id,seq,kind,shop_order_id,lat,lng) VALUES($1,$2,'pickup',$3,$4,$5)",
            [t.id, seq++, s.id, s.lat, s.lng],
          );
        await c.query(
          "INSERT INTO trip_stops(trip_id,seq,kind,delivery_id,lat,lng) VALUES($1,$2,'dropoff',$3,$4,$5)",
          [t.id, seq, de.id, o.delivery_lat, o.delivery_lng],
        );
      } else if (t.status !== 'offered' || t.delivery !== 'offered' || t.escalated_at) return;
      let round = Number(t.offer_round),
        until = t.round_until;
      if (!until || until <= now) {
        await c.query(
          "UPDATE trip_offers SET status='expired' WHERE trip_id=$1 AND status IN ('offered','seen') AND expires_at<=$2",
          [t.id, now],
        );
        // A late worker tick must never extend the four-minute deadline.
        const mode = o.mode === 'window' ? 'default' : 'on_demand';
        const end = o.mode === 'window' ? +o.slot_end : Infinity;
        let deadline = +(until ?? start);
        while (deadline <= +now && round < 2) {
          round++;
          deadline = Math.min(
            deadline + 1000 * n(mode + (round === 1 ? '.nearest_seconds' : '.all_seconds')),
            end,
          );
        }
        if (deadline <= +now) {
          await c.query(
            'UPDATE trips SET offer_round=$3,round_until=$4,escalated_at=$2 WHERE id=$1',
            [t.id, now, round, new Date(deadline)],
          );
          return;
        }
        until = new Date(deadline);
        await c.query('UPDATE trips SET offer_round=$2,round_until=$3 WHERE id=$1', [
          t.id,
          round,
          until,
        ]);
      }
      const candidates = await eligible(c, t.id, round, now, n);
      const existing = (
        await c.query('SELECT driver_id FROM trip_offers WHERE trip_id=$1 AND round=$2', [
          t.id,
          round,
        ])
      ).rows;
      let room = round === 1 ? n('nearest_count') - existing.length : candidates.length;
      for (const d of candidates) {
        if (room <= 0) break;
        if (existing.some((x) => x.driver_id === d.id)) continue;
        await c.query(
          'INSERT INTO trip_offers(trip_id,driver_id,round,offered_at,expires_at) VALUES($1,$2,$3,$4,$5)',
          [t.id, d.id, round, now, until],
        );
        room--;
      }
    }).catch(err=>console.error('Dispatch order failed',id,err));
}
export async function verifyDriver(c: PoolClient, a: AuthContext, clock: () => number) {
  const result = await c.query(
    `SELECT 1 FROM driver_profiles d JOIN users u ON u.id=d.user_id JOIN device_sessions ds ON ds.user_id=u.id
 WHERE d.user_id=$1 AND ds.id=$2 AND ds.refresh_hash=$3 AND ds.password_login_at IS NOT NULL AND ds.expires_at>$4 AND ds.revoked_at IS NULL
 AND u.is_active AND u.deleted_at IS NULL AND u.email_verified_at IS NOT NULL AND d.status='approved' FOR UPDATE OF d,u,ds`,
    [a.userId, a.sessionId, a.tokenHash, new Date(clock())],
  );
  if (!result.rowCount)
    throw new HttpError(403, 'Sign in as an approved driver with your password');
}
export function respond(
  pool: Pool,
  a: AuthContext,
  id: string,
  accept: boolean,
  clock: () => number,
) {
  return transaction(pool, async (c) => {
    const o = (
      await c.query(
        `SELECT o.id FROM orders o JOIN deliveries de ON de.order_id=o.id JOIN trip_offers f ON f.trip_id=de.trip_id
 WHERE f.id=$1 AND f.driver_id=$2 AND ${paid} AND de.status='offered' FOR UPDATE OF o`,
        [id, a.userId],
      )
    ).rows[0];
    if (!o) conflict();
    await verifyDriver(c, a, clock);
    const f = (
      await c.query(
        `SELECT f.* FROM trip_offers f JOIN trips t ON t.id=f.trip_id WHERE f.id=$1 AND f.status IN ('offered','seen') AND t.status='offered' AND t.escalated_at IS NULL AND t.offer_round=f.round FOR UPDATE OF t,f`,
        [id],
      )
    ).rows[0];
    if (!f || +f.expires_at <= clock()) conflict();
    if (accept) {
      const drivers = await eligible(c, f.trip_id, f.round, new Date(clock()), await policy(c), a);
      if (!drivers.some((d) => d.id === a.userId))
        conflict('Refresh your location and check your availability');
      const changed = await c.query(
        `UPDATE trips SET status='assigned',driver_id=$2,assigned_at=$3,last_response_at=$3 WHERE id=$1 AND status='offered' AND driver_id IS NULL AND round_until>$3`,
        [f.trip_id, a.userId, new Date(clock())],
      );
      if (!changed.rowCount) conflict();
      await c.query("UPDATE deliveries SET status='assigned' WHERE trip_id=$1", [f.trip_id]);
      await c.query(
        "UPDATE trip_offers SET status='lost_race' WHERE trip_id=$1 AND id<>$2 AND status IN ('offered','seen')",
        [f.trip_id, id],
      );
    }
    await c.query('UPDATE trip_offers SET status=$2,responded_at=$3 WHERE id=$1', [
      id,
      accept ? 'accepted' : 'rejected',
      new Date(clock()),
    ]);
    return { ok: true };
  });
}

// Keep the previous trip and offers as history. Move only the uncollected delivery.
export async function reoffer(c: PoolClient, id: string, now: Date, driver?: string, waiting = false) {
  const row = (
    await c.query(
      `SELECT o.id,o.slot_end FROM orders o JOIN deliveries de ON de.order_id=o.id
 WHERE de.trip_id=$1 AND ${paid} AND de.status IN ('offered','assigned') FOR UPDATE OF o`,
      [id],
    )
  ).rows[0];
  if (!row) conflict();
  if (!driver && row.slot_end && row.slot_end <= now)
    conflict('Window ended. Review with operations before rescheduling.');
  const closed = await c.query(
    `UPDATE trips SET status='cancelled',cancelled_at=$2,
 cancel_reason=CASE WHEN $3::uuid IS NULL THEN 'Operations retry' ELSE 'Driver released before pickup' END,
 cancel_counts_against_driver=(NOT $4 AND $3::uuid IS NOT NULL AND assigned_at < $2::timestamptz-
 (SELECT value::text::int FROM settings WHERE key='driver.free_cancel_seconds')*interval '1 second')
 WHERE id=$1 AND ((status='offered' AND escalated_at IS NOT NULL AND $3::uuid IS NULL)
 OR (status='assigned' AND driver_id=$3))`,
    [id, now, driver ?? null, waiting],
  );
  if (!closed.rowCount) conflict('Only uncollected trips can be reoffered');
  if(driver && !waiting){
    // Serialize the seven-day count. No automatic financial penalty.
    await c.query(`UPDATE driver_profiles SET lower_priority_until=$2::timestamptz+
    (SELECT value::text::integer FROM settings WHERE key='driver.lower_priority_hours')*interval '1 hour'
    WHERE user_id=$1 AND EXISTS(SELECT FROM trips WHERE id=$3 AND cancel_counts_against_driver)
    AND (SELECT count(*) FROM trips WHERE driver_id=$1 AND cancel_counts_against_driver
      AND cancelled_at > $2::timestamptz-interval '7 days' AND cancelled_at <= $2)>=
    (SELECT value::text::integer FROM settings WHERE key='driver.cancel_warning_count')`,[driver,now,id]);
  }
  const next = (
    await c.query(
      `INSERT INTO trips(kind,status,zone_id,bag_units_total,est_driver_earning_paise,created_at)
 SELECT kind,'offered',zone_id,bag_units_total,est_driver_earning_paise,$2 FROM trips WHERE id=$1 RETURNING id`,
      [id, now],
    )
  ).rows[0];
  await c.query(
    `INSERT INTO trip_stops(trip_id,seq,kind,shop_order_id,delivery_id,lat,lng)
 SELECT $2,seq,kind,shop_order_id,delivery_id,lat,lng FROM trip_stops WHERE trip_id=$1`,
    [id, next.id],
  );
  await c.query("UPDATE deliveries SET trip_id=$2,status='offered' WHERE trip_id=$1", [
    id,
    next.id,
  ]);
  return { ok: true };
}

// Refreshing the screen is not an explicit driver response. A new, valid
// foreground fix or the driver's check-in keeps a pre-pickup assignment alive.
export const deadlineSql=`GREATEST(t.assigned_at,t.last_response_at,
 (SELECT l.updated_at FROM driver_locations_current l JOIN device_sessions ds ON ds.id=l.session_id
 WHERE l.driver_id=t.driver_id AND ds.user_id=t.driver_id AND l.is_online AND NOT l.is_mock
 AND ds.password_login_at IS NOT NULL AND ds.revoked_at IS NULL AND ds.expires_at>l.updated_at))
 +(SELECT value::text::int FROM settings WHERE key='driver.ghost_minutes')*interval '1 minute'`;

async function checkMissedResponses(pool:Pool,clock:()=>number){
 const due=(await pool.query(`SELECT t.id,t.driver_id,o.id AS oid FROM trips t JOIN deliveries de ON de.trip_id=t.id
 JOIN orders o ON o.id=de.order_id WHERE t.status='assigned' AND de.status='assigned' AND ${paid}
 AND ${deadlineSql}<=$1`,[new Date(clock())])).rows;
 for(const r of due)await transaction(pool,async c=>{
 const order=await c.query("SELECT id FROM orders WHERE id=$1 AND status='placed' FOR UPDATE SKIP LOCKED",[r.oid]);
 if(!order.rowCount)return;
 await c.query("SELECT user_id FROM driver_profiles WHERE user_id=$1 FOR UPDATE",[r.driver_id]);
 const now=new Date(clock());
 const stale=await c.query(`SELECT t.id FROM trips t WHERE t.id=$1 AND t.status='assigned' AND ${deadlineSql}<=$2 FOR UPDATE`,[r.id,now]);
 if(!stale.rowCount)return;
 await reoffer(c,r.id,now,r.driver_id);
 await c.query("UPDATE trips SET cancel_reason='Missed driver check-in' WHERE id=$1",[r.id]);
 }).catch(err=>console.error('Missed response failed',r.oid,err));
}

async function releaseWaitingDrivers(pool:Pool,clock:()=>number) {
  const due = `FROM trip_stops s JOIN shop_orders so ON so.id=s.shop_order_id
    JOIN deliveries d ON d.order_id=so.order_id AND d.trip_id=s.trip_id
    JOIN trips t ON t.id=d.trip_id WHERE d.mode='on_demand' AND d.status IN ('assigned','picked_up')
    AND so.status='accepted' AND so.wait_flagged_at IS NULL AND s.arrived_at +
    (SELECT value::int FROM settings WHERE key='waiting.on_demand_wait_minutes')*interval '1 minute'<=$1`;
  const rows=await pool.query('SELECT s.id,so.order_id '+due,[new Date(clock())]);
  for(const r of rows.rows) await transaction(pool,async c=>{
    await c.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE',[r.order_id]);
    const now=new Date(clock());
    const stop=(await c.query('SELECT so.id,d.status,t.id trip,t.driver_id '+due+' AND s.id=$2',[now,r.id])).rows[0];
    if(!stop)return;
    await c.query('UPDATE shop_orders SET wait_flagged_at=$2 WHERE id=$1',[stop.id,now]);
    await c.query("INSERT INTO audit_logs(entity_type,entity_id,action) VALUES('shop_order',$1,'seller.driver_wait_exceeded')",[stop.id]);
    // A collected parcel stays with its driver until dropoff.
    if(stop.status==='assigned'){
      await reoffer(c,stop.trip,now,stop.driver_id,true);
      await c.query("UPDATE trips SET cancel_reason='Shop wait exceeded' WHERE id=$1",[stop.trip]);
    }
  }).catch(err=>console.error('Shop wait failed',r.id,err));
}
