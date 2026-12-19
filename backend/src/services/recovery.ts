import type {Pool,PoolClient} from 'pg';
import {transaction,conflict} from './dispatch.js';
import {postLedger} from './ledger.js';
import {SettingsService} from './settings.js';
import {windowsOn,windowRules} from './windows.js';
import {z} from 'zod';

export const evidence=z.object({
  reason:z.string().trim().min(5).max(500),
  // Required for unavailable customers. A refusal is verified by GPS arrival and the reason alone.
  calls:z.array(z.string().datetime()).max(10).optional(),
  noticeAt:z.string().datetime().optional(),
}).strict();

// Operations verifies timestamps against the contact record. Never trust a driver-supplied fee.
export async function closeAttempt(c:PoolClient,id:string,input:z.infer<typeof evidence>,now:Date){
  const a=(await c.query(`SELECT a.*,d.order_id,d.full_fee_paise,d.driver_earning_paise,
    (SELECT value::int FROM settings WHERE key='proof.gps_radius_m') radius,
    (SELECT value::int FROM settings WHERE key='proof.min_call_attempts') calls_needed,
    (SELECT value::int FROM settings WHERE key='proof.min_minutes_at_stop') minutes_needed,
    (SELECT value::int FROM settings WHERE key='unavailable.wait_minutes') wait_minutes
    FROM delivery_attempts a JOIN deliveries d ON d.id=a.delivery_id AND d.trip_id=a.trip_id
    JOIN orders o ON o.id=d.order_id JOIN trips t ON t.id=a.trip_id AND t.driver_id=a.driver_id
    WHERE a.id=$1 AND a.status='in_progress' AND a.reported_at IS NOT NULL AND d.status='on_the_way'
    AND o.status='placed' AND t.status='in_progress' FOR UPDATE OF o,d,a,t`,[id])).rows[0];
  if(!a)conflict('No active reported attempt');
  const refused=a.failure_kind==='refused';
  const calls=refused?[]:[...new Set((input.calls??[]).map(Date.parse))];
  const notice=input.noticeAt?Date.parse(input.noticeAt):null;
  const atPin=a.radius!=null && a.distance_to_pin_m!=null && a.distance_to_pin_m<=a.radius && !!a.arrived_at;
  const contactOk=refused || (a.calls_needed!=null && a.wait_minutes!=null && a.minutes_needed!=null && a.minutes_at_stop!=null &&
    a.minutes_at_stop>=Math.max(a.minutes_needed,a.wait_minutes) && calls.length>=a.calls_needed && notice!=null &&
    [...calls,notice].every(t=>t>=+a.arrived_at && t<=+a.reported_at));
  if(!atPin || !contactOk)
    conflict('Insufficient verified contact or arrival evidence');
  for(const time of calls)await c.query('INSERT INTO delivery_call_logs(attempt_id,called_at) VALUES($1,$2)',[id,new Date(time)]);
  const items=(await c.query(`INSERT INTO delivery_returns(attempt_id,item_id,state,created_at)
    SELECT $1,i.id,'pending',$4 FROM order_items i JOIN shop_orders s ON s.id=i.shop_order_id
    WHERE s.order_id=$2 AND s.status='picked_up' AND i.status='ok' AND ($3::integer=1 OR NOT i.perishable)
    RETURNING item_id`,[id,a.order_id,a.attempt_no,now])).rowCount;
  if(!items)conflict('Missing collected goods');
  const updated=await c.query(`UPDATE delivery_attempts SET status='failed_customer_unavailable',
    proof_ok=true,ended_at=$2,call_attempts=$3,retry_until=CASE WHEN attempt_no=1 AND EXISTS(
    SELECT FROM delivery_returns r JOIN order_items i ON i.id=r.item_id WHERE r.attempt_id=$1 AND NOT i.perishable)
    THEN $2::timestamptz+(SELECT value::int FROM settings WHERE key='failed.reattempt_pay_minutes')*interval '1 minute' END
    WHERE id=$1 RETURNING retry_until`,[id,now,calls.length]);
  await c.query("UPDATE deliveries SET status='failed' WHERE id=$1",[a.delivery_id]);
  await c.query("UPDATE trips SET status='completed',completed_at=$2 WHERE id=$1",[a.trip_id,now]);
  await c.query("DELETE FROM delivery_otps WHERE delivery_id=$1",[a.delivery_id]);
  await c.query(`INSERT INTO driver_earnings(driver_id,delivery_attempt_id,trip_id,kind,amount_paise,created_at)
    VALUES($1,$2,$3,'delivery',$4,$5)`,[a.driver_id,id,a.trip_id,a.driver_earning_paise,now]);
  return {...input,kind:a.failure_kind,priorStatus:a.status,driverId:a.driver_id,orderId:a.order_id,driverPay:a.driver_earning_paise,retryUntil:updated.rows[0].retry_until};
}

export async function confirmGoods(c:PoolClient,id:string,actor:string,dispose:boolean,now:Date){
  const result=await c.query(`UPDATE delivery_returns r SET state=$3,confirmed_by=$2,confirmed_at=$4
    FROM order_items i JOIN shop_orders s ON s.id=i.shop_order_id
    WHERE r.attempt_id=$1 AND r.item_id=i.id AND r.state='pending' AND
    (CASE WHEN $3='disposed' THEN i.perishable ELSE EXISTS(SELECT FROM shop_members m
    WHERE m.shop_id=s.shop_id AND m.user_id=$2 AND m.is_active) END)
    RETURNING r.item_id`,[id,actor,dispose?'disposed':'returned',now]);
  if(!result.rowCount)conflict('No matching goods awaiting confirmation');
  return {items:result.rows.map(r=>r.item_id)};
}

// Alert operations when a seller has not confirmed returned goods in time. No money moves here.
export async function escalateReturns(pool:Pool,now:Date){
  await pool.query(`UPDATE delivery_returns SET escalated_at=$1 WHERE state='pending' AND escalated_at IS NULL
    AND created_at<=$1::timestamptz-(SELECT value::text::int FROM settings WHERE key='failed.return_confirm_hours')*interval '1 hour'`,[now]);
}

// Operations confirms an escalated return after checking with the seller. Audited by the caller.
export const returnConfirmation=z.object({
  reason:z.string().trim().min(5).max(500),
  shopOrderId:z.string().uuid().optional(),
  itemIds:z.array(z.string().uuid()).min(1).max(100).optional()
}).strict();

export async function adminConfirmReturned(c:PoolClient,id:string,actor:string,now:Date,
  selection:z.infer<typeof returnConfirmation>){
  // Include previously confirmed rows so a stale request cannot switch shops.
  const shops=await c.query(`SELECT DISTINCT i.shop_order_id FROM delivery_returns r
    JOIN order_items i ON i.id=r.item_id WHERE r.attempt_id=$1`,[id]);
  const shop=selection.shopOrderId?.toLowerCase() ??
    (shops.rows.length===1 ? shops.rows[0].shop_order_id : undefined);
  if(!shop) conflict('Select a shop order for this attempt');
  const ids=selection.itemIds ?? null;
  const result=await c.query(`UPDATE delivery_returns r SET state='returned',confirmed_by=$2,confirmed_at=$3
    FROM order_items i WHERE r.attempt_id=$1 AND r.item_id=i.id AND r.state='pending'
    AND r.escalated_at IS NOT NULL AND NOT i.perishable AND i.shop_order_id=$4
    AND ($5::uuid[] IS NULL OR r.item_id=ANY($5::uuid[])) RETURNING r.item_id`,[id,actor,now,shop,ids]);
  // The audit transaction rolls back partial matches, including duplicate IDs.
  if(!result.rowCount || (ids && ids.length!==result.rowCount)) conflict('Check selected escalated returns');
  return {shopOrderId:shop,items:result.rows.map(r=>r.item_id)};
}

export async function recoverReturns(pool:Pool,clock=Date.now){
  const now=new Date(clock());
  await escalateReturns(pool,now);
  const due=await pool.query(`SELECT a.id,d.order_id FROM delivery_attempts a JOIN deliveries d ON a.delivery_id=d.id
    WHERE a.status='failed_customer_unavailable' AND a.resolved_at IS NULL AND d.status='failed'
    AND (a.retry_until IS NULL OR a.retry_until<=$1 OR a.retry_paid_at IS NOT NULL)
    AND NOT EXISTS(SELECT FROM delivery_returns WHERE attempt_id=a.id AND state='pending')`,[now]);
  for(const r of due.rows)await transaction(pool,async c=>{
    await c.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE',[r.order_id]);
    const a=(await c.query(`SELECT a.*,d.mode,d.order_id FROM delivery_attempts a JOIN deliveries d ON a.delivery_id=d.id
      WHERE a.id=$1 AND a.resolved_at IS NULL AND d.status='failed' FOR UPDATE`,[r.id])).rows[0];
    if(!a)return;
    if(a.retry_paid_at){
      if(a.mode==='window'){
        const rules=await windowRules(new SettingsService(pool));
        const next=[...windowsOn(now,rules),...windowsOn(new Date(+now+86400000),rules)]
          .find(w=>w.start>now && +w.end-+w.start<=rules.maxMinutes*60000);
        if(!next)conflict('No available retry window');
        await c.query('UPDATE orders SET slot_start=$2,slot_end=$3 WHERE id=$1',[a.order_id,next.start,next.end]);
      }
      // Returned goods stay set aside. No second inventory debit.
      await c.query(`UPDATE shop_orders s SET status=CASE WHEN EXISTS(SELECT FROM order_items i
        WHERE i.shop_order_id=s.id AND NOT i.perishable AND i.status='ok') THEN 'ready_for_pickup'::shop_order_status
        ELSE 'cancelled'::shop_order_status END,ready_at=$2,picked_up_at=NULL
        WHERE order_id=$1 AND status='picked_up'`,[a.order_id,now]);
      await c.query(`UPDATE deliveries SET attempt_no=2,trip_id=NULL,status='pending_dispatch',is_hot_food=false
        WHERE id=$1`,[a.delivery_id]);
    }else{
      const amount=Number((await c.query(`SELECT sum(i.line_total_paise) total FROM delivery_returns r
        JOIN order_items i ON i.id=r.item_id WHERE r.attempt_id=$1 AND NOT i.perishable AND r.state='returned'`,[a.id])).rows[0].total);
      if(amount){
        const refund=await c.query(`INSERT INTO refunds(order_id,payment_id,amount_paise,reason)
          SELECT $1,p.id,$2::bigint,'failed_delivery' FROM payments p WHERE p.order_id=$1 AND p.purpose='order' AND NOT EXISTS(SELECT FROM refunds WHERE payment_id=p.id AND reason='other')
          AND p.status='captured' AND p.amount_paise-coalesce((SELECT sum(amount_paise) FROM refunds WHERE payment_id=p.id),0)>=$2::bigint`,
          [a.order_id,amount]);
        if(refund.rowCount!==1)conflict('Check original capture balance');
        await postLedger(c,{kind:'order_cancelled',orderId:a.order_id,key:'failed:'+a.id,
          debit:'ORDER_HOLD',credit:'CUSTOMER_REFUND_PAYABLE',amountPaise:amount});
        await c.query(`WITH restocked AS (UPDATE inventory v SET quantity_available=quantity_available+i.qty
          FROM delivery_returns r JOIN order_items i ON i.id=r.item_id
          WHERE r.attempt_id=$1 AND i.product_id=v.product_id AND NOT i.perishable AND r.state='returned'
          RETURNING v.product_id,i.qty,v.quantity_available,v.quantity_reserved,i.shop_order_id)
          INSERT INTO inventory_movements(product_id,movement_type,available_delta,reserved_delta,available_after,reserved_after,shop_order_id,note)
          SELECT product_id,'adjust',qty,0,quantity_available,quantity_reserved,shop_order_id,'Confirmed delivery return' FROM restocked`,[a.id]);
      }
      await c.query("UPDATE orders SET status='cancelled',cancelled_at=$2,cancel_reason=$3 WHERE id=$1",[a.order_id,now,a.failure_kind==='refused'?'Customer refused delivery':'Customer unavailable']);
      await c.query("UPDATE shop_orders SET status='cancelled' WHERE order_id=$1 AND status='picked_up'",[a.order_id]);
    }
    await c.query('UPDATE delivery_attempts SET resolved_at=$2 WHERE id=$1',[a.id,now]);
  }).catch(err=>console.error('Return resolution failed',r.id,err));
}
