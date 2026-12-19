import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { adminGuard } from '../middleware/admin.js';
import { reoffer, transaction } from '../services/dispatch.js';
import { auditedChange } from './admin-reviews.js';

const reason = z.string().trim().min(5).max(500);
const common = { driverId: z.string().uuid(), reason };
export const releaseBody = z.discriminatedUnion('decision', [
  z.object({...common, verified:z.literal(true), decision:z.literal('exempt')}).strict(),
  z.object({...common, verified:z.literal(true), decision:z.literal('override'), overrideReason:reason}).strict(),
  z.object({...common, verified:z.boolean(), decision:z.literal('standard')}).strict()
]);

async function allowance(c:PoolClient, id:string, now:Date) {
  const assignment = (await c.query(
    "SELECT driver_id FROM trips WHERE id=$1 AND status='assigned'",[id])).rows[0];
  if (!assignment?.driver_id) throw new HttpError(409,'Only assigned trips before pickup are eligible');
  const driverId:string = assignment.driver_id;
  const {cap,day} = (await c.query(`SELECT
    (SELECT value::text::int FROM settings WHERE key='driver.emergency_monthly_cap') AS cap,
    (SELECT value::text::int FROM settings WHERE key='driver.emergency_reset_day') AS day`)).rows[0];
  if (!Number.isInteger(cap) || cap<0 || !Number.isInteger(day) || day<1 || day>28)
    throw new HttpError(409,'Check emergency release settings');
  const {used,reset} = (await c.query(`WITH period AS (
    SELECT date_trunc('month',timezone('Asia/Kolkata',$2::timestamptz)-make_interval(days=>$3::int-1))
       + make_interval(days=>$3::int-1) AS since)
    SELECT (since+interval '1 month') AT TIME ZONE 'Asia/Kolkata' AS reset,
      (SELECT count(*)::int FROM trips WHERE driver_id=$1 AND emergency_decision='exempt'
       AND cancelled_at >= (since AT TIME ZONE 'Asia/Kolkata')
       AND cancelled_at < ((since+interval '1 month') AT TIME ZONE 'Asia/Kolkata')) AS used
    FROM period`,[driverId,now,day])).rows[0];
  return {driverId,cap,used,resetsAt:reset.toISOString()};
}

export function registerEmergency(app:FastifyInstance,pool:Pool,pepper:string,clock:()=>number) {
  const ops={preHandler:adminGuard(pool,pepper,clock,['operations'])};
  const path='/admin/dispatch/:id/emergency-release';
  const params=z.object({id:z.string().uuid()});
  app.get(path,ops,req=>transaction(pool,c=>allowance(c,params.parse(req.params).id,new Date(clock()))));
  app.post(path,ops,async req=>{
    const {id}=params.parse(req.params);
    const body=releaseBody.parse(req.body);
    if(body.driverId===req.auth!.userId) throw new HttpError(403,'Another operator must review this trip');
    return auditedChange(pool,req.auth!.userId,'trip',id,'admin.dispatch.emergency_release',async c=>{
      // Serialize quota checks without taking the driver profile lock ahead of the order.
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[body.driverId]);
      const now=new Date(clock());
      const before=await allowance(c,id,now);
      if(before.driverId!==body.driverId) throw new HttpError(409,'Assignment changed');
      const exhausted=before.used>=before.cap;
      if(body.verified && (exhausted === (body.decision==='exempt')))
        throw new HttpError(409,exhausted?'Choose normal rules or give an override reason':'Use the available verified exemption');
      await reoffer(c,id,now,body.driverId,body.decision!=='standard');
      const result=await c.query(`UPDATE trips SET emergency_decision=$2,cancel_reason='Operations emergency release'
        WHERE id=$1 RETURNING cancel_counts_against_driver AS counted`,[id,body.decision]);
      return {...body, before, counted:result.rows[0].counted};
    });
  });
}
