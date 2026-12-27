import { lockOffboarding, offboardingBalance, offboardingParams, requireSettledBatches } from './driver-offboarding.js';
import { reclassifyDriverBatch, reverseDriverBatch } from '../services/financial-ledger.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { adminGuard } from '../middleware/admin.js';
import { createRequireRole } from '../middleware/auth.js';
import { HttpError } from '../errors.js';
import { auditedChange, page } from './admin-reviews.js';
import { transaction } from '../services/dispatch.js';

const idSchema = z.string().uuid();
const payoutPage = page.extend({
  limit: z.coerce.number().int().min(1).max(30).default(30),
});
export const statementPage = payoutPage.extend({
  pendingOffset: page.shape.offset.removeDefault().optional(),
});
export const destinationPage = payoutPage.extend({
  driverIds: z.string().max(30 * 37 - 1).refine(value =>
    value.split(',').every(id => idSchema.safeParse(id).success), 'Expected up to 30 driver IDs').optional(),
});
const params = z.object({ id: idSchema });
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const reference = z.string().trim().regex(/^[A-Za-z0-9/_-]{6,40}$/)
  .refine(v => !/^(MOCK|SIM)/i.test(v), 'Use an actual external reference').transform(v => v.toUpperCase());
const money = z.string().regex(/^[1-9]\d*$/);
const base = { previous: idSchema.nullable(), holderName: text(2, 100) };
export const driverDestination = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('bank'), accountNumber: z.string().regex(/^\d{6,20}$/), ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/) }).strict(),
  z.object({ ...base, kind: z.literal('upi'), upiId: z.string().regex(/^[A-Za-z0-9._-]{2,128}@[A-Za-z0-9.-]{2,64}$/) }).strict(),
]);
export const destinationDecision = z.discriminatedUnion('action', [
  z.object({ action: z.literal('verify'), method: z.enum(['bank_evidence','external_test_transfer']), reference, confirmedOwner: z.literal(true), reason: text(5,250) }).strict(),
  z.object({ action: z.literal('reject'), reason: text(5,250) }).strict(),
]);
const expected = { expectedNet: money, destinationId: idSchema };
export const finalDriverPayout = z.object({...expected,reason:text(5,500)}).strict();
export const closeDriverOffboarding = z.object({expectedNet:z.literal('0'),reason:text(5,500)}).strict();
export const payoutDecision = z.discriminatedUnion('action', [
  z.object({ action: z.literal('begin'), ...expected }).strict(),
  z.object({ action: z.literal('pay'), ...expected, reference, transferredAt: z.string().datetime(), confirmedExternalPayment: z.literal(true) }).strict(),
  z.object({ action: z.literal('fail'), ...expected, confirmedNoTransfer: z.literal(true), evidenceReference: reference, reason: text(5,250) }).strict(),
  z.object({ action: z.literal('retry'), ...expected }).strict(),
  // Voids a statement whose transfer has not started. Earnings go back to the driver's open balance.
  z.object({ action: z.literal('cancel'), ...expected, reason: text(5,250) }).strict(),
  z.object({ action: z.literal('rebind'), ...expected, newDestinationId: idSchema, reason: text(5,250) }).strict(),
]);
const conflict = (message: string): never => { throw new HttpError(409,message); };
const destColumns = 'id,owner_user_id AS "driverId",kind,last4,verified_at AS "verifiedAt",is_active AS active';
type DB = Pool | PoolClient;

function seal(key: string, id: string, field: string, value: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);
  c.setAAD(Buffer.from(id+':'+field));
  return 'manual-v1.'+Buffer.concat([iv,c.update(value,'utf8'),c.final(),c.getAuthTag()]).toString('base64');
}
function open(key: string,id: string,field: string,value: string) {
  if (!value.startsWith('manual-v1.')) throw new Error('Invalid payout ciphertext');
  const data = Buffer.from(value.slice(10),'base64');
  const d = createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),data.subarray(0,12));
  d.setAAD(Buffer.from(id+':'+field)); d.setAuthTag(data.subarray(-16));
  return Buffer.concat([d.update(data.subarray(12,-16)),d.final()]).toString('utf8');
}
async function lockDriver(c: PoolClient, uid: string) {
  const d = (await c.query(`SELECT d.status,u.email_verified_at AS "emailVerified",u.is_active AS active
    FROM driver_profiles d JOIN users u ON u.id=d.user_id WHERE d.user_id=$1 FOR UPDATE OF d`,[uid])).rows[0];
  if (!d) throw new HttpError(404,'Driver not found');
  return d;
}
async function activeDest(c: DB, uid: string, now: Date, lock=false) {
  return (await c.query(`SELECT * FROM payout_accounts WHERE owner_user_id=$1 AND driver_manual AND is_active
    AND verified_at IS NOT NULL AND verified_at<=$2`+(lock?' FOR UPDATE':''),[uid,now])).rows[0];
}
async function noPendingTransfer(c: DB,uid: string) {
  if ((await c.query(`SELECT 1 FROM payouts WHERE owner_user_id=$1 AND manual_driver AND status='ready' AND transfer_started_at IS NOT NULL`,[uid])).rowCount)
    conflict('A transfer is awaiting reconciliation. Destination cannot change yet.');
}
async function hasLegacy(c: DB,uid: string) {
  return Boolean((await c.query("SELECT 1 FROM payouts WHERE owner_user_id=$1 AND kind='driver' AND NOT manual_driver LIMIT 1",[uid])).rowCount);
}
async function minimum(c: DB) {
  const value = (await c.query("SELECT value FROM settings WHERE key='payout.driver_minimum_paise'")).rows[0]?.value;
  if (!Number.isSafeInteger(value) || value<=0) throw new Error('Invalid driver payout minimum');
  return String(value);
}
const cycle = `WITH policy AS (SELECT timezone('Asia/Kolkata',$1::timestamptz) AS local_now,
 (SELECT (value#>>'{}')::time FROM settings WHERE key='payout.driver_cutoff_local') AS closes,
 (SELECT (value#>>'{}')::time FROM settings WHERE key='payout.driver_paid_by_local') AS target),
 bounds AS (SELECT local_now::date-(local_now::time<closes)::int AS day,closes,target FROM policy),
 period AS (SELECT (day+closes) AT TIME ZONE 'Asia/Kolkata' AS cutoff,
 (day+(target<closes)::int+target) AT TIME ZONE 'Asia/Kolkata' AS due FROM bounds)`;
const candidates = ` SELECT e.driver_id AS "driverId",cutoff,due,count(*)::int AS count,
 coalesce(sum(amount_paise) FILTER(WHERE amount_paise>0),0)::text AS gross,
 (-coalesce(sum(amount_paise) FILTER(WHERE amount_paise<0),0))::text AS deductions,
 sum(amount_paise)::text AS net,
 (SELECT id FROM payout_accounts a WHERE a.owner_user_id=e.driver_id AND a.driver_manual AND a.is_active AND a.verified_at IS NOT NULL AND a.verified_at<=$1) AS "destinationId",
 EXISTS(SELECT 1 FROM payouts p WHERE p.owner_user_id=e.driver_id AND p.kind='driver' AND NOT p.manual_driver) AS legacy,
 (EXISTS(SELECT 1 FROM payouts p WHERE p.owner_user_id=e.driver_id AND p.manual_driver AND (p.status NOT IN ('paid','cancelled') OR p.cutoff_at=cutoff))
 OR EXISTS(SELECT 1 FROM driver_offboarding_requests r WHERE r.driver_id=e.driver_id AND r.status IN ('approved','closed'))
 -- Suspended, removed or deactivated drivers get no automatic statement. Admin decides (final payout path).
 OR NOT EXISTS(SELECT 1 FROM driver_profiles d JOIN users u ON u.id=d.user_id WHERE d.user_id=e.driver_id AND d.status='approved' AND u.is_active AND u.deleted_at IS NULL)) AS blocked
 FROM driver_earnings e CROSS JOIN period WHERE e.payout_id IS NULL AND e.created_at<=cutoff
 AND ($2::uuid IS NULL OR e.driver_id=$2) GROUP BY e.driver_id,cutoff,due ORDER BY e.driver_id`;

async function post(c: PoolClient,id: string,actor: string|null,net: string,paid: boolean) {
  const kind = paid?'driver_manual_paid':'driver_manual_due';
  const tx = (await c.query(`INSERT INTO ledger_transactions(kind,ref_type,ref_id,idempotency_key,created_by)
    VALUES($1,'payout',$2,$3,$4) RETURNING id`,[kind,id,kind+':'+id,actor])).rows[0];
  const added = await c.query(`INSERT INTO ledger_entries(txn_id,account_id,debit_paise,credit_paise)
    SELECT $1,id,CASE WHEN code=$3 THEN $2::bigint ELSE 0 END,CASE WHEN code=$4 THEN $2::bigint ELSE 0 END
    FROM ledger_accounts WHERE owner_id IS NULL AND code IN ($3,$4)`,
    [tx.id,net,paid?'DRIVER_PAYOUT_DUE':'DRIVER_PAYOUT_COST',paid?'BANK':'DRIVER_PAYOUT_DUE']);
  if (added.rowCount!==2) throw new Error('Missing driver settlement ledger accounts');
}

async function statementOk(c: DB,p: any) {
  const r=(await c.query(`SELECT count(*)::int AS lines,
    (SELECT count(*)::int FROM driver_earnings WHERE payout_id=$1) AS earnings,
    coalesce(sum(l.amount_paise) FILTER(WHERE l.amount_paise>0),0)::text AS gross,
    (-coalesce(sum(l.amount_paise) FILTER(WHERE l.amount_paise<0),0))::text AS deductions,
    coalesce(bool_or(e.id IS NULL OR e.payout_id IS DISTINCT FROM $1::uuid OR e.driver_id IS DISTINCT FROM $2::uuid
      OR e.amount_paise<>l.amount_paise OR e.created_at>$3 OR l.ref_type<>'driver_earning'),false) AS invalid
    FROM payout_lines l LEFT JOIN driver_earnings e ON l.ref_type='driver_earning' AND e.id=l.ref_id WHERE l.payout_id=$1`,
    [p.id,p.owner_user_id,p.cutoff_at])).rows[0];
  return r.lines>0 && r.lines===r.earnings && !r.invalid && r.gross===p.gross_paise &&
    r.deductions===p.deductions_paise && BigInt(r.gross)-BigInt(r.deductions)===BigInt(p.net_paise);
}
async function ledgerOk(c: DB,p: any,paid: boolean) {
  const kind=paid?'driver_manual_paid':'driver_manual_due';
  const rows=(await c.query(`SELECT a.code,a.owner_id,e.debit_paise,e.credit_paise,t.kind,t.ref_type,t.ref_id,t.idempotency_key
    FROM ledger_transactions t JOIN ledger_entries e ON e.txn_id=t.id JOIN ledger_accounts a ON a.id=e.account_id
    WHERE t.idempotency_key=$1 OR (t.ref_type='payout' AND t.ref_id=$2 AND t.kind=$3)`,[kind+':'+p.id,p.id,kind])).rows;
  if (paid && p.status!=='paid') return rows.length===0;
  const debit=paid?'DRIVER_PAYOUT_DUE':'DRIVER_PAYOUT_COST', credit=paid?'BANK':'DRIVER_PAYOUT_DUE';
  return rows.length===2 && rows.every(r=>!r.owner_id && r.kind===kind && r.ref_type==='payout' && r.ref_id===p.id && r.idempotency_key===kind+':'+p.id) &&
    rows.some(r=>r.code===debit && r.debit_paise===p.net_paise && r.credit_paise==='0') &&
    rows.some(r=>r.code===credit && r.credit_paise===p.net_paise && r.debit_paise==='0');
}

/** Only prepares locked statements. Never initiates an outside transfer. */
export async function runManualDriverPayouts(pool: Pool,now: Date,onError?: (driverId: string,error: unknown) => void) {
  const min=await minimum(pool);
  const rows=(await pool.query(cycle+candidates,[now,null])).rows;
  let created=0,failed=0;
  for (const row of rows) {
    if (row.legacy || row.blocked || !row.destinationId || BigInt(row.net)<BigInt(min)) continue;
    try {
      const made=await transaction(pool,async c=>{
        await lockDriver(c,row.driverId);
        const dest=await activeDest(c,row.driverId,now,true);
        if (!dest || await hasLegacy(c,row.driverId)) return false;
        const earnings=await c.query(cycle+` SELECT e.id FROM driver_earnings e CROSS JOIN period
          WHERE e.driver_id=$2 AND e.payout_id IS NULL AND e.created_at<=cutoff ORDER BY e.id FOR UPDATE OF e`,[now,row.driverId]);
        const v=(await c.query(cycle+candidates,[now,row.driverId])).rows[0];
        const currentMinimum=await minimum(c);
        if (!v || v.legacy || v.blocked || v.count!==earnings.rowCount || BigInt(v.net)<BigInt(currentMinimum)) return false;
        const id=randomUUID();
        await c.query(`INSERT INTO payouts(id,kind,owner_user_id,payout_account_id,cutoff_at,due_at,gross_paise,deductions_paise,net_paise,status,manual_driver)
          VALUES($1,'driver',$2,$3,$4,$5,$6,$7,$8,'ready',true)`,[id,row.driverId,dest.id,v.cutoff,v.due,v.gross,v.deductions,v.net]);
        const assigned=await c.query(`WITH assigned AS (UPDATE driver_earnings SET payout_id=$1 WHERE id=ANY($2::uuid[]) AND payout_id IS NULL RETURNING *)
          INSERT INTO payout_lines(payout_id,ref_type,ref_id,amount_paise,note) SELECT $1,'driver_earning',id,amount_paise,kind FROM assigned`,
          [id,earnings.rows.map(r=>r.id)]);
        if (assigned.rowCount!==v.count) throw new Error('Driver statement changed during preparation');
        await post(c,id,null,v.net,false);
        await reclassifyDriverBatch(c,id,row.driverId);
        await c.query("INSERT INTO audit_logs(entity_type,entity_id,action,after_data) VALUES('payout',$1,'driver.manual_prepare',$2)",[id,{ net:v.net, destinationId:dest.id, minimum:currentMinimum }]);
        return true;
      });
      if (made) created++;
    } catch (e) { failed++; onError?.(row.driverId,e); } // One invalid driver's statement cannot block everyone else.
  }
  return {created,failed};
}
async function lockBatch(c: PoolClient,id: string) {
  const owner=(await c.query('SELECT owner_user_id FROM payouts WHERE id=$1 AND manual_driver',[id])).rows[0];
  if (!owner) throw new HttpError(404,'Driver payout not found');
  await lockDriver(c,owner.owner_user_id);
  const p=(await c.query('SELECT * FROM payouts WHERE id=$1 AND manual_driver FOR UPDATE',[id])).rows[0];
  if (!p) throw new HttpError(404,'Driver payout not found');
  return p;
}
const state=(p: any)=>p.status==='ready' && p.transfer_started_at?'transfer_pending':p.status;
function result(p: any,repeated=false) {
  return {status:state(p),net:p.net_paise,destinationId:p.payout_account_id,reference:p.utr_ref??null,repeated};
}
export function registerManualDriverPayouts(app: FastifyInstance,pool: Pool,pepper: string,clock:()=>number,key?:string) {
  const enabled=Boolean(key);
  if (key && !/^[a-fA-F0-9]{64}$/.test(key)) throw new Error('Invalid manual payout key');
  const requireEnabled=()=>{ if (!key) throw new HttpError(403,'Manual driver payouts disabled'); return key; };
  const read={preHandler:adminGuard(pool,pepper,clock,['finance'])};
  const write={preHandler:adminGuard(pool,pepper,clock,['finance'],true)};
  const driver={preHandler:[createRequireRole(pool,pepper,['driver'],clock),async(req:FastifyRequest)=>{
    const a=req.auth!;
    if (!(await pool.query('SELECT 1 FROM device_sessions WHERE id=$1 AND user_id=$2 AND refresh_hash=$3 AND password_login_at IS NOT NULL AND revoked_at IS NULL AND expires_at>$4',
      [a.sessionId,a.userId,a.tokenHash,new Date(clock())])).rowCount) throw new HttpError(403,'Use driver sign-in');
  }]};
  app.get('/driver/payout-destination',driver,async req=>{
    const uid=req.auth!.userId;
    const d=(await pool.query('SELECT '+destColumns+' FROM payout_accounts WHERE owner_user_id=$1 AND driver_manual AND is_active',[uid])).rows[0]??null;
    const available=(await pool.query('SELECT coalesce(sum(amount_paise),0)::text AS net FROM driver_earnings WHERE driver_id=$1 AND payout_id IS NULL AND created_at<=$2',[uid,new Date(clock())])).rows[0].net;
    const min=await minimum(pool);
    return {enabled,destination:d,available,minimum:min,thresholdReached:BigInt(available)>=BigInt(min)};
  });
  app.put('/driver/payout-destination',driver,async req=>{
    const k=requireEnabled(),uid=req.auth!.userId,b=driverDestination.parse(req.body),id=randomUUID();
    return auditedChange(pool,uid,'payout_account',id,'driver.manual_destination_submit',async c=>{
      const d=await lockDriver(c,uid);
      if (!d.active || !d.emailVerified || d.status!=='approved') throw new HttpError(403,'Approved driver and verified email required');
      await noPendingTransfer(c,uid);
      const old=(await c.query('SELECT id FROM payout_accounts WHERE owner_user_id=$1 AND driver_manual AND is_active FOR UPDATE',[uid])).rows[0];
      if ((old?.id??null)!==b.previous) conflict('Destination changed. Refresh first.');
      if (old) await c.query('UPDATE payout_accounts SET is_active=false,updated_at=$2 WHERE id=$1',[old.id,new Date(clock())]);
      const last4=b.kind==='bank'?b.accountNumber.slice(-4):b.upiId.split('@')[0]!.slice(-4);
      await c.query(`INSERT INTO payout_accounts(id,owner_user_id,kind,holder_name,manual_holder_cipher,upi_id_cipher,bank_account_cipher,ifsc,last4,driver_manual)
        VALUES($1,$2,$3,'Private driver holder',$4,$5,$6,$7,$8,true)`,[id,uid,b.kind,seal(k,id,'holder',b.holderName),
        b.kind==='upi'?seal(k,id,'upi',b.upiId):null,b.kind==='bank'?seal(k,id,'bank',b.accountNumber):null,b.kind==='bank'?b.ifsc:null,last4]);
      return {kind:b.kind};
    });
  });
  app.get('/admin/driver-payout-destinations',read,async req=>{
    requireEnabled(); const {limit,offset,driverIds}=destinationPage.parse(req.query);
    return (await pool.query('SELECT '+destColumns+' FROM payout_accounts WHERE driver_manual AND is_active AND ($3::uuid[] IS NULL OR owner_user_id=ANY($3::uuid[])) ORDER BY (verified_at IS NOT NULL),created_at,id LIMIT $1 OFFSET $2',[limit,offset,driverIds?.split(',') ?? null])).rows;
  });
  app.get('/admin/driver-payout-destinations/:id/details',write,async (req,reply)=>{
    const k=requireEnabled(),{id}=params.parse(req.params);
    reply.header('Cache-Control','private, no-store');
    const d=(await pool.query('SELECT * FROM payout_accounts WHERE id=$1 AND driver_manual AND is_active',[id])).rows[0];
    if (!d) throw new HttpError(404,'Destination not found');
    await pool.query("INSERT INTO audit_logs(actor_id,entity_type,entity_id,action) VALUES($1,'payout_account',$2,'driver.manual_destination_view')",[req.auth!.userId,id]);
    return {id,kind:d.kind,holderName:open(k,id,'holder',d.manual_holder_cipher),
      accountNumber:d.bank_account_cipher?open(k,id,'bank',d.bank_account_cipher):null,
      upiId:d.upi_id_cipher?open(k,id,'upi',d.upi_id_cipher):null,ifsc:d.ifsc??null};
  });
  app.post('/admin/driver-payout-destinations/:id/decision',write,async req=>{
    requireEnabled(); const {id}=params.parse(req.params), b=destinationDecision.parse(req.body),actor=req.auth!.userId;
    return auditedChange(pool,actor,'payout_account',id,'driver.manual_destination_'+b.action,async c=>{
      const owner=(await c.query('SELECT owner_user_id FROM payout_accounts WHERE id=$1 AND driver_manual',[id])).rows[0];
      if (!owner) throw new HttpError(404,'Destination not found');
      await lockDriver(c,owner.owner_user_id);
      const d=(await c.query('SELECT * FROM payout_accounts WHERE id=$1 AND driver_manual AND is_active FOR UPDATE',[id])).rows[0];
      if (!d) return conflict('Destination no longer active');
      await noPendingTransfer(c,d.owner_user_id);
      if (b.action==='reject') {
        await c.query('UPDATE payout_accounts SET is_active=false,updated_at=$2 WHERE id=$1',[id,new Date(clock())]);
      } else {
        if (d.verified_at) conflict('Destination already verified');
        if ((await c.query('SELECT 1 FROM payouts WHERE NOT simulated AND upper(btrim(utr_ref))=$1',[b.reference])).rowCount) conflict('Reference already used');
        try { await c.query(`UPDATE payout_accounts SET verified_at=$2,manual_verified_by=$3,manual_verification_method=$4,manual_verification_ref=$5,updated_at=$2 WHERE id=$1`,[id,new Date(clock()),actor,b.method,b.reference]); }
        catch(e) { if ((e as {code?:string}).code==='23505') conflict('Reference already used'); throw e; }
      }
      return {status:b.action==='verify'?'verified':'rejected',reason:b.reason};
    });
  });
  app.get('/admin/driver-payouts',read,async req=>{
    const {limit,offset,pendingOffset}=statementPage.parse(req.query),now=new Date(clock()),min=await minimum(pool);
    // Only page the admin view. The settlement run must still process all eligible drivers.
    const pending=(await pool.query(cycle+candidates+' LIMIT $3 OFFSET $4',[now,null,limit,pendingOffset ?? offset])).rows;
    const batches=(await pool.query(`SELECT id,owner_user_id AS "driverId",payout_account_id AS "destinationId",cutoff_at AS cutoff,due_at AS due,
      gross_paise AS gross,deductions_paise AS deductions,net_paise AS net,
      CASE WHEN status='ready' AND transfer_started_at IS NOT NULL THEN 'transfer_pending' ELSE status::text END AS status,
      transfer_attempts AS attempts,transfer_started_at AS "transferStartedAt",utr_ref AS reference,paid_at AS "paidAt",coalesce(cancel_reason,failure_reason) AS reason,
      status NOT IN ('paid','cancelled') AND due_at<$3 AS overdue FROM payouts WHERE manual_driver ORDER BY (status IN ('paid','cancelled')),cutoff_at DESC,id LIMIT $1 OFFSET $2`,[limit,offset,now])).rows;
    return {enabled,now,minimum:min,pending:pending.map(p=>({...p,eligible:enabled && !p.legacy && !p.blocked && Boolean(p.destinationId) && BigInt(p.net)>=BigInt(min)})),batches};
  });
  app.post('/admin/driver-payouts/run',write,async req=>{
    requireEnabled(); const summary=await runManualDriverPayouts(pool,new Date(clock()));
    await pool.query("INSERT INTO audit_logs(actor_id,entity_type,action,after_data) VALUES($1,'payout','driver.manual_run',$2)",[req.auth!.userId,summary]);
    return summary;
  });
  app.post('/admin/driver-payouts/:id/decision',write,async req=>{
    requireEnabled(); const {id}=params.parse(req.params),b=payoutDecision.parse(req.body),actor=req.auth!.userId,now=new Date(clock());
    return auditedChange(pool,actor,'payout',id,'driver.manual_'+b.action,async c=>{
      const p=await lockBatch(c,id);
      if (p.net_paise!==b.expectedNet || p.payout_account_id!==b.destinationId) conflict('Statement or destination changed');
      if (p.status==='paid') {
        if (b.action==='pay' && b.reference===p.utr_ref && new Date(b.transferredAt).getTime()===p.paid_at.getTime()) return result(p,true);
        return conflict('Already paid');
      }
      if (p.status==='cancelled') {
        if (b.action==='cancel' && b.reason===p.cancel_reason) return {...result(p,true),reason:p.cancel_reason};
        return conflict('Statement is cancelled');
      }
      if (!await statementOk(c,p) || !await ledgerOk(c,p,false) || !await ledgerOk(c,p,true)) conflict('Statement or ledger mismatch; reconcile before proceeding');
      const dest=await activeDest(c,p.owner_user_id,now,true);
      if (b.action==='rebind') {
        if (p.transfer_started_at || !dest || dest.id!==b.newDestinationId || dest.id===p.payout_account_id) conflict('Cannot rebind destination');
        await c.query('UPDATE payouts SET payout_account_id=$2,updated_at=$3 WHERE id=$1',[id,b.newDestinationId,now]);
        p.payout_account_id=b.newDestinationId;
        return {...result(p),reason:b.reason};
      } else if (b.action==='cancel') {
        if (!['ready','failed'].includes(p.status) || p.transfer_started_at) conflict('Only a statement with no started transfer can be cancelled');
        await reverseDriverBatch(c,id,p.owner_user_id,BigInt(p.net_paise),actor);
        // Copy the exact original lines before removing their active assignment.
        const archived=await c.query(`INSERT INTO cancelled_driver_payout_lines(id,payout_id,earning_id,amount_paise,note)
          SELECT id,payout_id,ref_id,amount_paise,note FROM payout_lines WHERE payout_id=$1 AND ref_type='driver_earning'`,[id]);
        const removed=await c.query('DELETE FROM payout_lines WHERE payout_id=$1',[id]);
        if(!archived.rowCount || archived.rowCount!==removed.rowCount) conflict('Statement archive mismatch');
        await c.query('UPDATE driver_earnings SET payout_id=NULL WHERE payout_id=$1',[id]);
        await c.query(`UPDATE payouts SET status='cancelled',cancelled_at=$2,cancelled_by=$3,cancel_reason=$4,failure_reason=NULL,updated_at=$2 WHERE id=$1`,[id,now,actor,b.reason]);
        p.status='cancelled';p.cancel_reason=b.reason;
        if(!(await c.query('SELECT cancelled_driver_statement_ok($1) AS ok',[id])).rows[0].ok)
          conflict('Cancelled statement archive did not reconcile');
        return {...result(p),reason:b.reason};
      } else if (b.action==='fail') {
        if (p.status!=='ready' || !p.transfer_started_at) conflict('No unresolved transfer');
        await c.query(`UPDATE payouts SET status='failed',transfer_started_at=NULL,transfer_started_by=NULL,failure_reason=$2,updated_at=$3 WHERE id=$1`,[id,b.reason,now]);
        p.status='failed';p.transfer_started_at=null;
        return {...result(p),evidenceReference:b.evidenceReference,reason:b.reason};
      } else {
        if (!dest || dest.id!==p.payout_account_id) conflict('Pinned destination is not active and verified');
        if (b.action==='retry') {
          if (p.status!=='failed') conflict('Batch is not failed');
          await c.query("UPDATE payouts SET status='ready',failure_reason=NULL,updated_at=$2 WHERE id=$1",[id,now]); p.status='ready';
        } else if (b.action==='begin') {
          if (p.status!=='ready' || p.transfer_started_at) conflict('Transfer already started or not ready');
          await c.query('UPDATE payouts SET transfer_started_at=$2,transfer_started_by=$3,transfer_attempts=transfer_attempts+1,updated_at=$2 WHERE id=$1',[id,now,actor]);p.transfer_started_at=now;
        } else {
          const paidAt=new Date(b.transferredAt);
          if (p.status!=='ready' || !p.transfer_started_at || paidAt<p.transfer_started_at || paidAt>now) conflict('Transfer must be reserved and externally completed');
          if ((await c.query('SELECT 1 FROM payout_accounts WHERE driver_manual AND upper(manual_verification_ref)=$1',[b.reference])).rowCount) conflict('Verification reference cannot be a payout reference');
          try { await c.query(`UPDATE payouts SET status='paid',utr_ref=$2,paid_by=$3,paid_at=$4,failure_reason=NULL,updated_at=$5 WHERE id=$1`,[id,b.reference,actor,paidAt,now]); }
          catch(e) { if ((e as {code?:string}).code==='23505') conflict('Transfer reference already recorded'); throw e; }
          await post(c,id,actor,p.net_paise,true);p.status='paid';p.utr_ref=b.reference;
        }
      }
      return result(p);
    });
  });

  app.post('/admin/driver-offboarding/:id/final-payout',write,async req=>{
    requireEnabled();
    const {id:requestId}=offboardingParams.parse(req.params),b=finalDriverPayout.parse(req.body);
    const actor=req.auth!.userId,id=randomUUID(),now=new Date(clock());
    return auditedChange(pool,actor,'payout',id,'driver.offboarding_final_prepare',async c=>{
      const r=await lockOffboarding(c,requestId);
      if(r.status!=='approved') conflict('Operations approval required.');
      const uid=r.driver_id;
      requireSettledBatches(await offboardingBalance(c,uid));
      const dest=await activeDest(c,uid,now,true);
      if(!dest || dest.id!==b.destinationId) conflict('Review the current verified destination.');
      const earnings=(await c.query('SELECT id,amount_paise,created_at FROM driver_earnings WHERE driver_id=$1 AND payout_id IS NULL ORDER BY id FOR UPDATE',[uid])).rows;
      if(earnings.some(e=>+e.created_at>+now)) conflict('Future-dated earnings need reconciliation.');
      let gross=0n,deductions=0n;
      for(const e of earnings){const a=BigInt(e.amount_paise);if(a>0n)gross+=a;else deductions-=a;}
      const net=(gross-deductions).toString();
      if(BigInt(net)<=0n || net!==b.expectedNet) conflict('Review the exact outstanding balance.');
      if((await c.query('SELECT 1 FROM payouts WHERE owner_user_id=$1 AND manual_driver AND cutoff_at=$2',[uid,now])).rowCount)
        conflict('A statement already exists at this cutoff. Refresh the review.');
      await c.query(`INSERT INTO payouts(id,kind,owner_user_id,payout_account_id,cutoff_at,due_at,gross_paise,deductions_paise,net_paise,status,manual_driver,offboarding_request_id)
        VALUES($1,'driver',$2,$3,$4,$4,$5,$6,$7,'ready',true,$8)`,[id,uid,dest.id,now,gross.toString(),deductions.toString(),net,requestId]);
      const assigned=await c.query(`WITH assigned AS (UPDATE driver_earnings SET payout_id=$1 WHERE id=ANY($2::uuid[]) AND payout_id IS NULL RETURNING *)
        INSERT INTO payout_lines(payout_id,ref_type,ref_id,amount_paise,note) SELECT $1,'driver_earning',id,amount_paise,kind FROM assigned`,[id,earnings.map(e=>e.id)]);
      if(assigned.rowCount!==earnings.length) conflict('Earnings changed. Refresh the review.');
      await post(c,id,actor,net,false);
      await reclassifyDriverBatch(c,id,uid);
      return {status:'ready',net,destinationId:dest.id,offboardingRequestId:requestId,reason:b.reason};
    });
  });
  app.post('/admin/driver-offboarding/:id/close',write,async req=>{
    const {id}=offboardingParams.parse(req.params),b=closeDriverOffboarding.parse(req.body),actor=req.auth!.userId,now=new Date(clock());
    return auditedChange(pool,actor,'driver_offboarding',id,'admin.offboarding_close',async c=>{
      const r=await lockOffboarding(c,id);
      if(r.status!=='approved') conflict('Operations approval required.');
      const uid=r.driver_id,balance=await offboardingBalance(c,uid);
      requireSettledBatches(balance);
      if(balance.unbatchedNet!=='0') conflict('Outstanding earnings or deductions must be reconciled before closure.');
      const future=await c.query('SELECT 1 FROM driver_earnings WHERE driver_id=$1 AND payout_id IS NULL AND created_at>$2 LIMIT 1',[uid,now]);
      if(future.rowCount) conflict('Future-dated earnings need review.');
      const history=(await c.query('SELECT * FROM payouts WHERE owner_user_id=$1 AND manual_driver ORDER BY id FOR UPDATE',[uid])).rows;
      for(const p of history) {
        if(p.status==='cancelled') {
          if(!(await c.query('SELECT cancelled_driver_statement_ok($1) AS ok',[p.id])).rows[0].ok ||
            !await ledgerOk(c,p,false) || !await ledgerOk(c,p,true))
            conflict('Cancelled statement history must reconcile before closure.');
          continue;
        }
        if(p.status!=='paid' || !p.utr_ref || !await statementOk(c,p) || !await ledgerOk(c,p,false) || !await ledgerOk(c,p,true))
          conflict('Driver payment history must reconcile before closure.');
      }
      await c.query("UPDATE driver_offboarding_requests SET status='closed',closed_at=$2,closed_by=$3,close_reason=$4 WHERE id=$1",[id,now,actor,b.reason]);
      await c.query("UPDATE driver_profiles SET status='removed',updated_at=$2,review_version=gen_random_uuid() WHERE user_id=$1",[uid,now]);
      await c.query('DELETE FROM driver_locations_current WHERE driver_id=$1',[uid]);
      // Remove driver-only registrations, not shared customer/device sessions.
      await c.query('DELETE FROM driver_push_devices p USING device_sessions ds WHERE p.session_id=ds.id AND ds.user_id=$1',[uid]);
      return {status:'closed',reason:b.reason,unbatchedNet:balance.unbatchedNet,unbatchedCount:balance.unbatchedCount};
    });
  });
  app.get('/admin/driver-payouts/reconciliation',read,async (_req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    return transaction(pool,async c=>{
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const rows=(await c.query('SELECT * FROM payouts WHERE manual_driver ORDER BY cutoff_at,id')).rows;
      const checks={statement:0,ledger:0,destination:0};
      const cancelledMismatches=(await c.query("SELECT count(*)::int AS count FROM payouts p WHERE p.manual_driver AND p.status='cancelled' AND NOT cancelled_driver_statement_ok(p.id)")).rows[0].count;
      const wrongKind=(await c.query("SELECT count(*)::int AS count FROM driver_earnings e JOIN payouts p ON p.id=e.payout_id WHERE p.kind<>'driver'")).rows[0].count;
      let transferPending=0;
      for (const p of rows) {
        if (p.status==='cancelled') continue; // its reversal is checked by the financial ledger reconciliation
        if (!await statementOk(c,p)) checks.statement++;
        if (!await ledgerOk(c,p,false) || !await ledgerOk(c,p,true)) checks.ledger++;
        if (!(await c.query('SELECT 1 FROM payout_accounts WHERE id=$1 AND owner_user_id=$2 AND driver_manual AND verified_at IS NOT NULL AND manual_verified_by IS NOT NULL AND manual_verification_ref IS NOT NULL',[p.payout_account_id,p.owner_user_id])).rowCount) checks.destination++;
        if (p.status==='ready' && p.transfer_started_at) transferPending++;
      }
      const legacy=(await c.query("SELECT count(*)::int AS count FROM payouts WHERE kind='driver' AND NOT manual_driver")).rows[0].count;
      const unbatched=(await c.query('SELECT count(*)::int AS count,coalesce(sum(amount_paise),0)::text AS net FROM driver_earnings WHERE payout_id IS NULL')).rows[0];
      return {ok:!legacy && !wrongKind && !cancelledMismatches && Object.values(checks).every(v=>v===0),checks,legacy,wrongKind,cancelledMismatches,transferPending,unbatched,batches:rows.length};
    });
  });
}
