import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { adminGuard } from '../middleware/admin.js';
import { HttpError } from '../errors.js';
import { auditedChange } from './admin-reviews.js';

export const prepareBatch = z
  .object({
    driverId: z.string().uuid(),
    cutoff: z.string().datetime(),
    net: z.string().regex(/^[1-9]\d*$/),
    fingerprint: z.string().length(32),
  })
  .strict();
export const decision = z.discriminatedUnion('action', [
  z.object({ action: z.literal('pay'), expectedNet: z.string().regex(/^[1-9]\d*$/) }).strict(),
  z.object({ action: z.literal('fail'), reason: z.string().trim().min(5).max(250) }).strict(),
  z.object({ action: z.literal('retry') }).strict(),
]);

// The current cycle is the most recent closed day in India, regardless of server timezone.
const cycle = `WITH policy AS (SELECT timezone('Asia/Kolkata',$1::timestamptz) AS local_now,
 (SELECT (value#>>'{}')::time FROM settings WHERE key='payout.driver_cutoff_local') AS closes,
 (SELECT (value#>>'{}')::time FROM settings WHERE key='payout.driver_paid_by_local') AS target),
 bounds AS (SELECT local_now::date-(local_now::time<closes)::int AS day,closes,target FROM policy),
 period AS (SELECT (day+closes) AT TIME ZONE 'Asia/Kolkata' AS cutoff,
 (day+(target<closes)::int+target) AT TIME ZONE 'Asia/Kolkata' AS due FROM bounds)`;
const candidates = `SELECT driver_id AS "driverId",cutoff,due,count(*)::int AS count,
 coalesce(sum(amount_paise) FILTER(WHERE amount_paise>0),0)::text gross,
 -coalesce(sum(amount_paise) FILTER(WHERE amount_paise<0),0) AS deductions,
 sum(amount_paise)::text net,md5(string_agg(e.id::text||'/'||e.amount_paise::text,',' ORDER BY e.id)) fingerprint
 FROM driver_earnings e CROSS JOIN period
 WHERE e.created_at<=cutoff AND e.payout_id IS NULL
 AND NOT EXISTS(SELECT 1 FROM payouts p WHERE p.simulated AND p.owner_user_id=e.driver_id AND p.cutoff_at=cutoff)
 AND ($2::uuid IS NULL OR driver_id=$2) GROUP BY driver_id,cutoff,due ORDER BY driver_id`;

async function post(c: PoolClient, id: string, actor: string, net: string, paid: boolean) {
  const kind = paid ? 'sim_driver_paid' : 'sim_driver_due';
  const tx = (
    await c.query(
      `INSERT INTO ledger_transactions(kind,ref_type,ref_id,idempotency_key,created_by)
 VALUES($1,'payout',$2,$3,$4) RETURNING id`,
      [kind, id, kind + ':' + id, actor],
    )
  ).rows[0];
  const lines = await c.query(
    `INSERT INTO ledger_entries(txn_id,account_id,debit_paise,credit_paise)
 SELECT $1,id,CASE WHEN code=$3 THEN $2::bigint ELSE 0 END,CASE WHEN code=$4 THEN $2::bigint ELSE 0 END
 FROM ledger_accounts WHERE owner_id IS NULL AND code IN ($3,$4)`,
    [
      tx.id,
      net,
      paid ? 'SIM_DRIVER_DUE' : 'SIM_DRIVER_COST',
      paid ? 'SIM_DRIVER_FUNDS' : 'SIM_DRIVER_DUE',
    ],
  );
  if (lines.rowCount !== 2) throw new Error('Missing simulation accounts');
}

export function registerSettlements(
  app: FastifyInstance,
  pool: Pool,
  pepper: string,
  clock: () => number,
  enabled: boolean,
) {
  const read = { preHandler: adminGuard(pool, pepper, clock, ['finance']) };
  const write = { preHandler: adminGuard(pool, pepper, clock, ['finance'], true) };
  const requireMock = () => {
    if (!enabled) throw new HttpError(403, 'Settlement simulation disabled');
  };
  app.get('/admin/driver-settlements', read, async () => {
    const now = new Date(clock());
    const pending = (await pool.query(cycle + candidates, [now, null])).rows;
    const batches = (
      await pool.query(
        `SELECT id,owner_user_id AS "driverId",cutoff_at AS cutoff,due_at AS due,
 gross_paise gross,deductions_paise deductions,net_paise net,status,utr_ref AS reference,
 failure_reason AS reason,paid_at AS "paidAt",status<>'paid' AND due_at<=$1 AS overdue
 FROM payouts WHERE simulated ORDER BY (status='paid'),cutoff_at DESC,id`,
        [now],
      )
    ).rows;
    return { enabled, now, pending, batches };
  });
  app.post('/admin/driver-settlements', write, async (req) => {
    requireMock();
    const b = prepareBatch.parse(req.body),
      actor = req.auth!.userId,
      id = randomUUID(),
      now = new Date(clock());
    return auditedChange(pool, actor, 'payout', id, 'driver.mock_ready', async (c) => {
      await c.query('SELECT user_id FROM driver_profiles WHERE user_id=$1 FOR UPDATE', [
        b.driverId,
      ]);
      const args = [now, b.driverId];
      const rows = await c.query(
        cycle +
          ` SELECT id FROM driver_earnings CROSS JOIN period WHERE driver_id=$2 AND payout_id IS NULL AND created_at<=cutoff ORDER BY id FOR UPDATE OF driver_earnings`,
        args,
      );
      const v = (await c.query(cycle + candidates, args)).rows[0];
      if (
        !v ||
        v.count !== rows.rowCount ||
        v.net !== b.net ||
        v.fingerprint !== b.fingerprint ||
        v.cutoff.toISOString() !== b.cutoff
      )
        throw new HttpError(409, 'Earnings changed. Refresh and review.');
      await c.query(
        `INSERT INTO payouts(id,kind,owner_user_id,cutoff_at,due_at,gross_paise,deductions_paise,net_paise,status,simulated)
 VALUES($1,'driver',$2,$3,$4,$5,$6,$7,'ready',true)`,
        [id, b.driverId, v.cutoff, v.due, v.gross, v.deductions, v.net],
      );
      await c.query(
        `WITH assigned AS (UPDATE driver_earnings SET payout_id=$1 WHERE id=ANY($2::uuid[]) AND payout_id IS NULL RETURNING *)
 INSERT INTO payout_lines(payout_id,ref_type,ref_id,amount_paise,note) SELECT $1,'driver_earning',id,amount_paise,kind FROM assigned`,
        [id, rows.rows.map((r) => r.id)],
      );
      await post(c, id, actor, v.net, false);
      return { status: 'ready', net: v.net };
    });
  });
  app.post('/admin/driver-settlements/:id/decision', write, async (req) => {
    requireMock();
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params),
      actor = req.auth!.userId,
      b = decision.parse(req.body);
    return auditedChange(pool, actor, 'payout', id, 'driver.mock_' + b.action, async (c) => {
      const p = (await c.query('SELECT * FROM payouts WHERE id=$1 AND simulated FOR UPDATE', [id]))
        .rows[0];
      if (!p) throw new HttpError(404, 'Batch not found');
      if (p.status !== (b.action === 'retry' ? 'failed' : 'ready'))
        throw new HttpError(409, 'Refresh this batch.');
      const status = b.action === 'pay' ? 'paid' : b.action === 'fail' ? 'failed' : 'ready';
      const reason = b.action === 'fail' ? b.reason : null;
      if (b.action === 'pay') {
        // Existing, pre-onboarding demo fixtures can still exercise the settlement simulator.
        const driver=(await c.query('SELECT review_state FROM driver_profiles WHERE user_id=$1 FOR UPDATE',[p.owner_user_id])).rows[0];
        const dest=(await c.query('SELECT verified_at FROM payout_accounts WHERE owner_user_id=$1 AND demo_driver AND is_active FOR UPDATE',[p.owner_user_id])).rows[0];
        if((driver.review_state!=='initial'||dest)&&!dest?.verified_at)
          throw new HttpError(409,'Verify the simulated payout destination first.');
        const lines = await c.query(
          `SELECT l.amount_paise FROM payout_lines l JOIN driver_earnings e ON e.id=l.ref_id AND e.payout_id=l.payout_id
 WHERE l.payout_id=$1 AND l.ref_type='driver_earning' AND e.driver_id=$2 AND e.amount_paise=l.amount_paise FOR UPDATE OF l,e`,
          [id, p.owner_user_id],
        );
        const counts = (
          await c.query(
            'SELECT (SELECT count(*)::int FROM driver_earnings WHERE payout_id=$1) earnings,(SELECT count(*)::int FROM payout_lines WHERE payout_id=$1) lines',
            [id],
          )
        ).rows[0];
        let gross = 0n,
          deductions = 0n;
        for (const l of lines.rows) {
          const n = BigInt(l.amount_paise);
          if (n > 0n) gross += n;
          else deductions -= n;
        }
        if (
          counts.earnings !== lines.rowCount ||
          counts.lines !== lines.rowCount ||
          gross !== BigInt(p.gross_paise) ||
          deductions !== BigInt(p.deductions_paise) ||
          b.expectedNet !== p.net_paise
        )
          throw new HttpError(409, 'Statement mismatch. Review before retrying.');
        await post(c, id, actor, p.net_paise, true);
      }
      await c.query(
        `UPDATE payouts SET status=$2,failure_reason=$3,paid_by=$4,paid_at=$5,utr_ref=$6 WHERE id=$1`,
        [
          id,
          status,
          reason,
          status === 'paid' ? actor : null,
          status === 'paid' ? new Date(clock()) : null,
          status === 'paid' ? 'MOCK-' + id : null,
        ],
      );
      return { status, net: p.net_paise, reason };
    });
  });
}
