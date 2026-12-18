import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';
import { z } from 'zod';
import { adminGuard } from '../middleware/admin.js';
import { HttpError } from '../errors.js';
import { auditedChange, page } from './admin-reviews.js';

const id = z.string().uuid();
const params = z.object({ id });
const doc = z.enum(['photo', 'id_proof', 'licence', 'vehicle_registration']);
export const packet = z
  .object({
    version: id,
    vehicleNumber: z.string().trim().toUpperCase().max(16),
    documents: z
      .array(
        z
          .object({
            type: doc,
            image: z
              .string()
              .min(100)
              .max(200000)
              .regex(/^[a-zA-Z0-9+/]+={0,2}$/),
            expiry: z.string().date().nullable(),
          })
          .strict(),
      )
      .min(2)
      .max(4),
  })
  .strict();
export const review = z
  .object({
    action: z.enum(['approve', 'reject', 'suspend', 'reactivate', 'reapply']),
    version: id,
    reason: z.string().trim().min(5).max(250),
  })
  .strict();
export const destination = z
  .object({ kind: z.enum(['upi', 'bank']), previous: id.nullable() })
  .strict();
export const testResult = z.object({ result: z.enum(['success', 'failed']) }).strict();
export const queueFilter = page.extend({ status: z.enum(['pending', 'approved', 'suspended']) });
const invalid = (message: string): never => {
  throw new HttpError(409, message);
};
const columns = `d.user_id AS id,u.full_name AS name,u.email_verified_at IS NOT NULL AS "emailVerified",d.status,d.vehicle_type AS vehicle,
 d.vehicle_number AS registration,v.requires_licence AS motor,d.review_version AS version,d.review_state AS state,d.review_note AS note,
 d.rating_avg::text AS rating,d.rating_count AS ratings,
 (SELECT count(*)::int FROM trips WHERE driver_id=d.user_id AND status='completed') completed,
 (SELECT count(*)::int FROM trips WHERE driver_id=d.user_id AND cancel_counts_against_driver AND cancelled_at>=$1::timestamptz-interval '7 days') cancellations,
 ARRAY(SELECT json_build_object('id',x.id,'type',x.doc_type,'expiry',to_char(x.expires_on,'YYYY-MM-DD'),'verified',x.verified_at IS NOT NULL,
 'alert',CASE WHEN x.expires_on<timezone('Asia/Kolkata',$1::timestamptz)::date THEN 'expired' WHEN x.expires_on<=timezone('Asia/Kolkata',$1::timestamptz)::date+30 THEN 'due soon' ELSE NULL END)
 FROM driver_documents x WHERE x.driver_id=d.user_id AND x.demo_image IS NOT NULL ORDER BY x.doc_type) AS documents
 FROM driver_profiles d JOIN users u ON u.id=d.user_id JOIN vehicle_config v ON v.vehicle_type=d.vehicle_type
 WHERE u.is_active AND u.deleted_at IS NULL`;
const payColumns = `id,owner_user_id AS "driverId",kind,last4,verified_at AS "verifiedAt",test_transfer_ref AS reference,demo_failed AS failed FROM payout_accounts WHERE demo_driver AND is_active`;
async function lock(c: PoolClient, uid: string, now: Date) {
  const d = (await c.query('SELECT ' + columns + ' AND d.user_id=$2 FOR UPDATE OF d,u', [now, uid]))
    .rows[0];
  if (!d) throw new HttpError(404, 'Driver not found');
  return d;
}
async function idle(c: PoolClient, uid: string) {
  if (
    (
      await c.query(
        "SELECT 1 FROM trips WHERE driver_id=$1 AND status IN ('assigned','in_progress')",
        [uid],
      )
    ).rowCount
  )
    invalid('Resolve the active trip first.');
  await c.query('DELETE FROM driver_locations_current WHERE driver_id=$1', [uid]);
}
export function registerVerification(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  clock: () => number,
  driver: {
    preHandler: ((r: FastifyRequest, reply: import('fastify').FastifyReply) => Promise<void>)[];
  },
  enabled: boolean,
) {
  const key = Buffer.from(hkdfSync('sha256', pepper, 'nijomart.local', 'demo-images.v1', 32));
  const ops = { preHandler: adminGuard(pool, pepper, clock, ['operations']) };
  const decide = { preHandler: adminGuard(pool, pepper, clock, ['operations'], true) };
  const finance = { preHandler: adminGuard(pool, pepper, clock, ['finance']) };
  const check = () => {
    if (!enabled) throw new HttpError(403, 'Local simulation only');
  };
  const now = () => new Date(clock());
  app.get('/driver/verification', driver, async (req) => {
    check();
    const uid = req.auth!.userId;
    const profile = (await pool.query('SELECT ' + columns + ' AND d.user_id=$2', [now(), uid]))
      .rows[0];
    const payout =
      (await pool.query('SELECT ' + payColumns + ' AND owner_user_id=$1', [uid])).rows[0] ?? null;
    return { profile, payout };
  });
  app.put('/driver/verification', driver, async (req) => {
    check();
    const uid = req.auth!.userId,
      b = packet.parse(req.body),
      at = now();
    await auditedChange(pool, uid, 'driver', uid, 'driver.demo_submit', async (c) => {
      const d = await lock(c, uid, at);
      if (
        d.version !== b.version ||
        !['pending', 'approved'].includes(d.status) ||
        !d.emailVerified
      )
        invalid('Refresh your profile and verify your email before submitting.');
      const types = d.motor
        ? ['photo', 'id_proof', 'licence', 'vehicle_registration']
        : ['photo', 'id_proof'];
      if (
        types.length !== b.documents.length ||
        !types.every((t) => b.documents.some((x) => x.type === t))
      )
        invalid('Supply each required document once.');
      if (d.motor ? !/^[A-Z0-9]{5,16}$/.test(b.vehicleNumber) : !!b.vehicleNumber)
        invalid('Check vehicle registration. Use 5–16 letters or digits for a motor vehicle.');
      await idle(c, uid);
      await c.query('DELETE FROM driver_documents WHERE driver_id=$1 AND demo_image IS NOT NULL', [
        uid,
      ]);
      for (const x of b.documents) {
        if (['licence', 'vehicle_registration'].includes(x.type) && !x.expiry)
          invalid('Add the expiry date.');
        const image = Buffer.from(x.image, 'base64');
        if (image.readUInt16BE(0) !== 0xffd8 || image.readUInt16BE(image.length - 2) !== 0xffd9)
          throw new HttpError(400, 'Use a JPEG image.');
        const uuid = randomUUID(),
          iv = randomBytes(12),
          cipher = createCipheriv('aes-256-gcm', key, iv);
        cipher.setAAD(Buffer.from(uid + uuid + x.type));
        const bytes = Buffer.concat([
          iv,
          cipher.update(image),
          cipher.final(),
          cipher.getAuthTag(),
        ]);
        const inserted = await c.query(
          `INSERT INTO driver_documents(id,driver_id,doc_type,storage_path,expires_on,demo_image)
 SELECT $1,$2,$3,$4,$5,$6 WHERE $5::date IS NULL OR $5::date>=timezone('Asia/Kolkata',$7::timestamptz)::date`,
          [uuid, uid, x.type, 'local-demo/' + uuid, x.expiry, bytes, at],
        );
        if (!inserted.rowCount) invalid('Replace expired documents before submitting.');
      }
      await c.query(
        "UPDATE driver_profiles SET vehicle_number=$2,status='pending',review_state='submitted',review_version=gen_random_uuid(),review_note=NULL,approved_at=NULL,approved_by=NULL WHERE user_id=$1",
        [uid, b.vehicleNumber || null],
      );
      return { types };
    });
    return { ok: true };
  });
  app.get('/admin/driver-reviews', ops, async (req) => {
    check();
    const { status, limit, offset } = queueFilter.parse(req.query);
    return (
      await pool.query(
        'SELECT ' +
          columns +
          ` AND d.status=$2 ORDER BY (d.review_state='submitted') DESC,d.updated_at DESC,d.user_id LIMIT $3 OFFSET $4`,
        [now(), status, limit, offset],
      )
    ).rows;
  });
  app.get(
    '/admin/driver-documents/:id',
    { preHandler: adminGuard(pool, pepper, clock, ['operations'], true) },
    async (req) => {
      check();
      const { id } = params.parse(req.params);
      const x = (
        await pool.query(
          'SELECT driver_id,doc_type,demo_image FROM driver_documents WHERE id=$1 AND demo_image IS NOT NULL',
          [id],
        )
      ).rows[0];
      if (!x) throw new HttpError(404, 'Document unavailable');
      const buf: Buffer = x.demo_image,
        decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      decipher.setAAD(Buffer.from(x.driver_id + id.toLowerCase() + x.doc_type));
      decipher.setAuthTag(buf.subarray(-16));
      const image = Buffer.concat([
        decipher.update(buf.subarray(12, -16)),
        decipher.final(),
      ]).toString('base64');
      await pool.query(
        "INSERT INTO audit_logs(actor_id,entity_type,entity_id,action) VALUES($1,'driver_document',$2,'driver.demo_view')",
        [req.auth!.userId, id],
      );
      return { image };
    },
  );
  app.post('/admin/driver-reviews/:id/decision', decide, async (req) => {
    check();
    const { id } = params.parse(req.params),
      b = review.parse(req.body),
      actor = req.auth!.userId,
      at = now();
    await auditedChange(pool, actor, 'driver', id, 'driver.demo_' + b.action, async (c) => {
      const d = await lock(c, id, at);
      if (d.version !== b.version) invalid('This application changed. Refresh and review again.');
      if (
        b.action === 'suspend'
          ? d.status !== 'approved'
          : ['reactivate', 'reapply'].includes(b.action)
            ? d.status !== 'suspended'
            : d.status !== 'pending' || d.state !== 'submitted'
      )
        invalid('Action unavailable for this application.');
      await idle(c, id);
      const approve = b.action === 'approve' || b.action === 'reactivate';
      const expired = d.documents.some((x: { alert: string }) => x.alert === 'expired');
      if (
        approve &&
        (!d.emailVerified ||
          expired ||
          d.documents.length !== (d.motor ? 4 : 2) ||
          (d.motor && !d.registration))
      )
        invalid('Check email, vehicle and current documents.');
      if (approve)
        await c.query(
          'UPDATE driver_documents SET verified_at=$2,verified_by=$3 WHERE driver_id=$1 AND demo_image IS NOT NULL',
          [id, at, actor],
        );
      const status = approve ? 'approved' : b.action === 'suspend' ? 'suspended' : 'pending';
      await c.query(
        `UPDATE driver_profiles SET status=$2,review_note=$3,review_version=gen_random_uuid(),review_state=$4,approved_at=$5,approved_by=$6 WHERE user_id=$1`,
        [
          id,
          status,
          b.reason,
          approve ? 'verified' : ['reject', 'reapply'].includes(b.action) ? 'changes' : d.state,
          approve ? at : null,
          approve ? actor : null,
        ],
      );
      return { status, reason: b.reason };
    });
    return { ok: true };
  });
  app.put('/driver/demo-destination', driver, async (req) => {
    check();
    const uid = req.auth!.userId,
      b = destination.parse(req.body);
    await auditedChange(pool, uid, 'driver', uid, 'driver.demo_destination', async (c) => {
      const d = await lock(c, uid, now());
      if (!d.emailVerified) invalid('Verify your email first.');
      const old = (
        await c.query(
          'SELECT id FROM payout_accounts WHERE demo_driver AND is_active AND owner_user_id=$1 FOR UPDATE',
          [uid],
        )
      ).rows[0];
      if ((old?.id ?? null) !== b.previous) invalid('Destination changed. Refresh first.');
      if (old) await c.query('UPDATE payout_accounts SET is_active=false WHERE id=$1', [old.id]);
      await c.query(
        `INSERT INTO payout_accounts(owner_user_id,kind,holder_name,upi_id_cipher,bank_account_cipher,ifsc,last4,demo_driver)
 VALUES($1,$2,'Demo driver',$3,$4,$5,'0000',true)`,
        [
          uid,
          b.kind,
          b.kind === 'upi' ? 'SIMULATED' : null,
          b.kind === 'bank' ? 'SIMULATED' : null,
          b.kind === 'bank' ? 'TEST0000000' : null,
        ],
      );
      return { kind: b.kind };
    });
    return { ok: true };
  });
  app.get('/admin/demo-destinations', finance, async (req) => {
    check();
    const { limit, offset } = page.parse(req.query);
    return (
      await pool.query(
        'SELECT ' +
          payColumns +
          ' ORDER BY (verified_at IS NOT NULL),created_at DESC,id LIMIT $1 OFFSET $2',
        [limit, offset],
      )
    ).rows;
  });
  app.post(
    '/admin/demo-destinations/:id/test',
    { preHandler: adminGuard(pool, pepper, clock, ['finance'], true) },
    async (req) => {
      check();
      const { id } = params.parse(req.params),
        { result } = testResult.parse(req.body);
      await auditedChange(
        pool,
        req.auth!.userId,
        'demo_destination',
        id,
        'driver.demo_test',
        async (c) => {
          const r = await c.query(
            `UPDATE payout_accounts SET verified_at=$2,test_transfer_ref=$3,demo_failed=$4
 WHERE id=$1 AND demo_driver AND is_active AND verified_at IS NULL`,
            [
              id,
              result === 'success' ? now() : null,
              result === 'success' ? 'MOCK-' + id.toLowerCase() : null,
              result === 'failed',
            ],
          );
          if (!r.rowCount) invalid('Destination changed or already verified.');
          return { result };
        },
      );
      return { ok: true };
    },
  );
}
