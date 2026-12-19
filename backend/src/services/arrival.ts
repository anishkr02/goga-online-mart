import type { Pool } from 'pg';
import type { AuthContext } from '../middleware/auth.js';
import { conflict, deadlineSql, transaction, verifyDriver } from './dispatch.js';
import { StraightLineProvider } from '../pricing/distance.js';

export function tripAction(
  pool: Pool,
  a: AuthContext,
  trip: string,
  action: 'check-in' | 'arrive' | 'unavailable' | 'refused' | 'shop-arrival',
  clock: () => number,
) {
  return transaction(pool, async (c) => {
    const shop = action==='shop-arrival';
    const row = shop ? (await c.query(`SELECT s.id,s.lat,s.lng,t.id trip FROM trip_stops s
      JOIN trips t ON t.id=s.trip_id JOIN shop_orders so ON so.id=s.shop_order_id
      JOIN orders o ON o.id=so.order_id JOIN deliveries d ON d.order_id=o.id AND d.trip_id=t.id
      WHERE s.id=$1 AND t.driver_id=$2 AND t.status IN ('assigned','in_progress') AND o.mode='on_demand'
      AND so.status='accepted' AND o.status='placed' FOR UPDATE OF o,t`,[trip,a.userId])).rows[0] : (
      await c.query(
        `SELECT de.id,o.id AS oid,o.delivery_lat AS lat,o.delivery_lng AS lng
 FROM orders o JOIN deliveries de ON de.order_id=o.id JOIN trips t ON t.id=de.trip_id
 WHERE t.id=$1 AND t.driver_id=$2 AND o.status='placed' AND de.status=$3 FOR UPDATE OF o`,
        [trip, a.userId, action === 'check-in' ? 'assigned' : 'on_the_way'],
      )
    ).rows[0];
    if (!row) conflict();
    await verifyDriver(c, a, clock);
    const now = new Date(clock());
    if (action === 'check-in') {
      const update = await c.query(
        `UPDATE trips t SET last_response_at=$2 WHERE id=$1 AND status='assigned' AND ${deadlineSql}>$2`,
        [trip, now],
      );
      if (!update.rowCount) conflict('Check-in expired. Refresh your trip.');
      return { ok: true };
    }
    const point = (
      await c.query(
        `SELECT l.lat,l.lng,l.accuracy_m FROM driver_locations_current l WHERE driver_id=$1 AND session_id=$2
 AND is_online AND NOT is_mock AND updated_at<=$3 AND updated_at>$3::timestamptz-
 (SELECT value::text::int FROM settings WHERE key='dispatch.location_max_age_seconds')*interval '1 second' FOR UPDATE`,
        [a.userId, a.sessionId, now],
      )
    ).rows[0];
    if (!point) conflict('Check in with a fresh location at the delivery pin.');
    const { meters } = await new StraightLineProvider(1).distance(point, row);
    const policy = (
      await c.query(`SELECT (SELECT value::text::int FROM settings WHERE key='proof.gps_radius_m') radius,
 (SELECT value::text::int FROM settings WHERE key='unavailable.wait_minutes') wait_minutes`)
    ).rows[0];
    if (meters > policy.radius || point.accuracy_m == null || point.accuracy_m > policy.radius)
      conflict('Move closer to the pin or improve location accuracy.');
    if(shop){
      await c.query('UPDATE trip_stops SET arrived_at=coalesce(arrived_at,$2) WHERE id=$1',[trip,now]);
      await c.query('UPDATE trips SET last_response_at=$2 WHERE id=$1',[row.trip,now]);
      return {ok:true};
    }
    if (action === 'arrive') {
      await c.query(
        `INSERT INTO delivery_attempts(delivery_id,attempt_no,driver_id,trip_id,arrived_at,distance_to_pin_m)
 VALUES($1,(SELECT attempt_no FROM deliveries WHERE id=$1),$2,$3,$4,$5) ON CONFLICT(delivery_id,attempt_no) DO NOTHING`,
        [row.id, a.userId, trip, now, meters],
      );
    } else {
      const refused = action === 'refused';
      const reported = await c.query(
        `UPDATE delivery_attempts SET reported_at=$3::timestamptz,failure_kind=$5,minutes_at_stop=floor(extract(epoch FROM ($3::timestamptz-arrived_at))/60)
 WHERE delivery_id=$1 AND driver_id=$2 AND status='in_progress' AND reported_at IS NULL
 AND ($6::boolean OR arrived_at<=$3::timestamptz-$4::int*interval '1 minute') RETURNING id`,
        [row.id, a.userId, now, policy.wait_minutes, refused ? 'refused' : 'unavailable', refused],
      );
      if (!reported.rowCount)
        conflict(refused ? 'Mark arrival first and report once.' : 'Mark arrival first, wait ' + policy.wait_minutes + ' minutes and report once.');
      await c.query(
        `INSERT INTO issue_reports(order_id,reporter_id,reason) VALUES($1,$2,$3)`,
        [row.oid, a.userId, refused
          ? 'Customer refused delivery at drop-off. Operations must verify before any decision.'
          : 'Customer unavailable at drop-off. Operations must verify contact attempts before any decision.'],
      );
    }
    return { ok: true };
  });
}
