import { hmacSha256Hex, safeEqualHex } from './crypto.js';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../middleware/auth.js';
import { conflict, transaction, verifyDriver } from './dispatch.js';

// Also called after a remaining seller cancels during a multi-shop pickup.
export async function depart(c: PoolClient, order: string) {
  await c.query(
    `UPDATE deliveries SET status='on_the_way' WHERE order_id=$1 AND status='picked_up'
 AND NOT EXISTS(SELECT FROM shop_orders WHERE order_id=$1 AND status NOT IN ('picked_up','cancelled','rejected'))`,
    [order],
  );
}

export function pickup(pool: Pool, a: AuthContext, id: string, clock: () => number) {
  return transaction(pool, async (c) => {
    const row = (
      await c.query(
        `SELECT o.id,de.attempt_no,s.trip_id,s.shop_order_id,so.status FROM orders o JOIN deliveries de ON de.order_id=o.id
 JOIN trips t ON t.id=de.trip_id JOIN trip_stops s ON s.trip_id=t.id JOIN shop_orders so ON so.id=s.shop_order_id AND so.order_id=o.id
 WHERE s.id=$1 AND t.driver_id=$2 AND t.status IN ('assigned','in_progress') AND s.kind='pickup'
 AND o.status='placed' AND o.payment_status IN ('paid','partially_refunded') AND de.status IN ('assigned','picked_up')
 FOR UPDATE OF o`,
        [id, a.userId],
      )
    ).rows[0];
    if (!row) conflict('Pickup unavailable');
    await verifyDriver(c, a, clock);
    const now = new Date(clock());
    // The join above may have read the old trip while waiting on the order lock.
    // Recheck who owns the delivery in a new statement before touching stock.
    const current = await c.query(
      `SELECT 1 FROM deliveries de JOIN trips t ON t.id=de.trip_id
       WHERE de.order_id=$1 AND t.id=$2 AND t.driver_id=$3
       AND t.status IN ('assigned','in_progress') AND de.status IN ('assigned','picked_up')
       FOR UPDATE OF de,t`,
      [row.id, row.trip_id, a.userId],
    );
    if (!current.rowCount) conflict('Assignment changed. Refresh your trip.');
    const changed = await c.query(
      "UPDATE shop_orders SET status='picked_up',picked_up_at=$2 WHERE id=$1 AND status='ready_for_pickup'",
      [row.shop_order_id, now],
    );
    if (!changed.rowCount) conflict('This shop must be ready and not yet collected');
    const lines = await c.query(
      "SELECT product_id,reserved_delta FROM inventory_movements WHERE shop_order_id=$1 AND movement_type='reserve' ORDER BY product_id",
      [row.shop_order_id],
    );
    for (const line of row.attempt_no===2 ? [] : lines.rows) {
      const result = await c.query(
        `WITH updated AS (UPDATE inventory SET quantity_reserved=quantity_reserved-$2 WHERE product_id=$1 AND quantity_reserved>=$2 RETURNING *)
 INSERT INTO inventory_movements(product_id,movement_type,available_delta,reserved_delta,available_after,reserved_after,shop_order_id)
 SELECT product_id,'commit',0,-$2::integer,quantity_available,quantity_reserved,$3 FROM updated`,
        [line.product_id, line.reserved_delta, row.shop_order_id],
      );
      if (!result.rowCount) conflict('Stock reservation missing');
    }
    await c.query('UPDATE trip_stops SET completed_at=$2 WHERE id=$1', [id, now]);
    await c.query(
      "UPDATE trips SET status='in_progress',started_at=COALESCE(started_at,$2) WHERE id=$1",
      [row.trip_id, now],
    );
    await c.query("UPDATE deliveries SET status='picked_up' WHERE order_id=$1", [row.id]);
    await depart(c, row.id);
    return { ok: true };
  });
}

// The customer requests the code in-app. Derive the displayed value from the
// expiry and a private key so refreshing the page does not invalidate it.
function displayCode(key: string, id: string, expires: Date) {
  const digest = hmacSha256Hex(key, 'delivery:display:' + id + ':' + expires.toISOString());
  return String(parseInt(digest.slice(0, 12), 16) % 1000000).padStart(6, '0');
}
const proof = (key: string, id: string, code: string) =>
  hmacSha256Hex(key, 'delivery:verify:' + id + ':' + code);
export function customerCode(
  pool: Pool,
  user: string,
  order: string,
  clock: () => number,
  key: string,
) {
  return transaction(pool, async (c) => {
    const de = (
      await c.query(
        `SELECT de.id FROM orders o JOIN deliveries de ON de.order_id=o.id
 WHERE o.customer_id=$1 AND o.id=$2 AND o.status='placed' AND de.status='on_the_way' FOR UPDATE OF o,de`,
        [user, order],
      )
    ).rows[0];
    if (!de) conflict('The delivery code is available after all pickups.');
    const otp = (
      await c.query('SELECT * FROM delivery_otps WHERE delivery_id=$1 FOR UPDATE', [de.id])
    ).rows[0];
    const now = clock();
    if (otp?.verified_at) conflict();
    if (otp?.expires_at > now) {
      if (otp.attempts >= otp.max_attempts)
        conflict('Too many attempts. Request a new code after expiry.');
      return { code: displayCode(key, de.id, otp.expires_at), expiresAt: otp.expires_at };
    }
    const expiresAt = new Date(now + 600000);
    const code = displayCode(key, de.id, expiresAt);
    await c.query(
      `INSERT INTO delivery_otps(delivery_id,code_hash,expires_at) VALUES($1,$2,$3)
 ON CONFLICT(delivery_id) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0`,
      [de.id, proof(key, de.id, code), expiresAt],
    );
    return { code, expiresAt };
  });
}
export async function deliver(
  pool: Pool,
  a: AuthContext,
  trip: string,
  code: string,
  clock: () => number,
  key: string,
) {
  const success = await transaction(pool, async (c) => {
    const de = (
      await c.query(
        `SELECT de.* FROM orders o JOIN deliveries de ON de.order_id=o.id JOIN trips t ON t.id=de.trip_id
 WHERE t.id=$1 AND t.driver_id=$2 AND o.status='placed' AND o.payment_status IN ('paid','partially_refunded')
 AND t.status='in_progress' AND de.status='on_the_way' FOR UPDATE OF o`,
        [trip, a.userId],
      )
    ).rows[0];
    if (!de) conflict('No active drop-off');
    await verifyDriver(c, a, clock);
    const otp = (
      await c.query('SELECT * FROM delivery_otps WHERE delivery_id=$1 FOR UPDATE', [de.id])
    ).rows[0];
    const now = new Date(clock());
    if (
      !otp ||
      otp.verified_at ||
      !otp.expires_at ||
      otp.expires_at <= now ||
      otp.attempts >= otp.max_attempts
    )
      conflict('Ask the customer for a valid, unexpired delivery code.');
    if (!safeEqualHex(otp.code_hash, proof(key, de.id, code))) {
      await c.query('UPDATE delivery_otps SET attempts=attempts+1 WHERE delivery_id=$1', [de.id]);
      return false;
    }
    await c.query('UPDATE delivery_otps SET verified_at=$2 WHERE delivery_id=$1', [de.id, now]);
    await c.query('UPDATE trip_stops SET completed_at=$2 WHERE delivery_id=$1 AND trip_id=$3', [de.id, now,trip]);
    await c.query(
      "UPDATE shop_orders SET status='delivered' WHERE order_id=$1 AND status='picked_up'",
      [de.order_id],
    );
    await c.query("UPDATE deliveries SET status='delivered',delivered_at=$2 WHERE id=$1", [
      de.id,
      now,
    ]);
    await c.query("UPDATE trips SET status='completed',completed_at=$2 WHERE id=$1", [trip, now]);
    await c.query("UPDATE orders SET status='completed',completed_at=$2 WHERE id=$1", [
      de.order_id,
      now,
    ]);
    const attempt = (
      await c.query(
        `INSERT INTO delivery_attempts(delivery_id,trip_id,driver_id,attempt_no,status,proof_ok,ended_at)
 VALUES($1,$2,$3,(SELECT attempt_no FROM deliveries WHERE id=$1),'delivered',true,$4) ON CONFLICT(delivery_id,attempt_no) DO UPDATE
 SET status='delivered',proof_ok=true,ended_at=excluded.ended_at
 WHERE delivery_attempts.status='in_progress' AND delivery_attempts.trip_id=excluded.trip_id AND delivery_attempts.driver_id=excluded.driver_id RETURNING id`,
        [de.id, trip, a.userId, now],
      )
    ).rows[0];
    await c.query(
      `INSERT INTO driver_earnings(driver_id,delivery_attempt_id,trip_id,kind,amount_paise,created_at)
 VALUES($1,$2,$3,'delivery',$4,$5)`,
      [a.userId, attempt.id, trip, de.driver_earning_paise, now],
    );
    return true;
  });
  // Throw only after committing the failed attempt.
  if (!success) conflict('Incorrect delivery code.');
  return { ok: true };
}
