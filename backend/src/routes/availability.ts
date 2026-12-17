import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { HttpError, UnauthorizedError } from '../errors.js';
import { createRequireRole } from '../middleware/auth.js';
import type { SettingsService } from '../services/settings.js';

export const locationSchema = z
  .object({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
    accuracyM: z.number().finite().nonnegative().max(100000),
    capturedAt: z.string().datetime({ offset: true }),
    mocked: z.literal(false),
  })
  .strict();

// Shared by the driver's status and the admin counter. A stored fix alone
// never proves a driver is still available.
export const currentDocuments = (driver:string,instant:string) =>
 `NOT EXISTS (SELECT FROM driver_documents x WHERE x.driver_id=${driver} AND x.demo_image IS NOT NULL
 AND (x.verified_at IS NULL OR x.expires_on<timezone('Asia/Kolkata',${instant}::timestamptz)::date))`;
export const onlineSql = `d.status='approved' AND ${currentDocuments('d.user_id','stop')} AND u.is_active AND u.deleted_at IS NULL
 AND u.email_verified_at IS NOT NULL AND l.is_online AND NOT l.is_mock
 AND ds.user_id=d.user_id AND ds.revoked_at IS NULL AND ds.expires_at>stop
 AND ds.password_login_at IS NOT NULL AND l.updated_at > oldest AND l.updated_at <= stop`;

export function registerAvailability(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  clock: () => number,
  settings: SettingsService,
) {
  const guard = { preHandler: createRequireRole(pool, pepper, ['driver'], clock) };
  const maxAge = () => settings.getPositiveIntSetting('dispatch.location_max_age_seconds');

  app.get('/driver/availability', guard, async (req, reply) => {
    const auth = req.auth!;
    const age = await maxAge();
    const now = clock();
    const {
      rows: [row],
    } = await pool.query(
      `
   WITH bounds AS (SELECT $3::timestamptz AS stop, $4::timestamptz AS oldest)
   SELECT d.status,d.vehicle_type AS "vehicleType",d.bag_capacity_units AS "bagCapacity",
     u.email_verified_at IS NOT NULL AS "emailVerified",
     COALESCE((${onlineSql}),false) AS online
   FROM driver_profiles d JOIN users u ON u.id=d.user_id CROSS JOIN bounds
   JOIN device_sessions ds ON ds.id=$2 AND ds.user_id=d.user_id
   LEFT JOIN driver_locations_current l ON l.driver_id=d.user_id AND l.session_id=ds.id
   WHERE d.user_id=$1 AND ds.password_login_at IS NOT NULL AND ds.refresh_hash=$5
   AND ds.revoked_at IS NULL AND ds.expires_at>stop`,
      [auth.userId, auth.sessionId, new Date(now), new Date(now - age * 1000), auth.tokenHash],
    );
    if (!row) throw new UnauthorizedError();
    return reply.header('Cache-Control', 'no-store').send({ ...row, maxAgeSeconds: age });
  });

  app.put('/driver/availability', guard, async (req) => {
    const point = locationSchema.parse(req.body);
    const auth = req.auth!;
    const age = await maxAge();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const check = await client.query(
        `SELECT 1 FROM users u JOIN driver_profiles d ON d.user_id=u.id
       JOIN device_sessions s ON s.user_id=u.id WHERE u.id=$1 AND s.id=$2 AND s.refresh_hash=$3
       AND u.is_active AND u.deleted_at IS NULL AND u.email_verified_at IS NOT NULL
       AND d.status='approved' AND (${currentDocuments('d.user_id','$4')} OR EXISTS(SELECT FROM trips WHERE driver_id=d.user_id AND status IN ('assigned','in_progress'))) AND s.password_login_at IS NOT NULL AND s.revoked_at IS NULL
       AND s.expires_at>$4 FOR UPDATE OF u,d,s`,
        [auth.userId, auth.sessionId, auth.tokenHash, new Date(clock())],
      );
      if (!check.rowCount)
        throw new HttpError(403, 'Check driver approval, email verification and document expiry.');
      const now = clock();
      const fix = Date.parse(point.capturedAt);
      if (!Number.isFinite(fix) || fix > now || now - fix >= age * 1000)
        throw new HttpError(400, 'Get a fresh GPS reading and check your device clock');
      const result = await client.query(
        `INSERT INTO driver_locations_current
       (driver_id,session_id,lat,lng,accuracy_m,is_online,is_mock,updated_at)
       VALUES ($1,$2,$3,$4,$5,true,false,$6)
       ON CONFLICT(driver_id) DO UPDATE SET session_id=excluded.session_id,lat=excluded.lat,
       lng=excluded.lng,accuracy_m=excluded.accuracy_m,speed_mps=NULL,
       is_online=true,is_mock=false,updated_at=excluded.updated_at
       WHERE driver_locations_current.updated_at<=excluded.updated_at`,
        [auth.userId, auth.sessionId, point.lat, point.lng, point.accuracyM, new Date(fix)],
      );
      if (!result.rowCount) throw new HttpError(409, 'A newer location is already available');
      await client.query('COMMIT');
      return { online: true, expiresAt: new Date(fix + age * 1000).toISOString() };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });

  app.delete('/driver/availability', guard, async (req) => {
    const auth = req.auth!;
    await pool.query(
      `DELETE FROM driver_locations_current l USING device_sessions s
     WHERE l.driver_id=$1 AND l.session_id=$2 AND s.id=l.session_id AND s.refresh_hash=$3`,
      [auth.userId, auth.sessionId, auth.tokenHash],
    );
    return { online: false };
  });
}
