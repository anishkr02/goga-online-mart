import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createScratchDatabase } from './helpers/db.js';
import { adminConfirmReturned, recoverReturns } from '../src/services/recovery.js';
import { auditedChange } from '../src/routes/admin-reviews.js';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { MockGateway } from '../src/services/gateway.js';

it('scopes confirmations to one shop, rolls back mixed selections and serializes duplicate decisions', async () => {
  const db = await createScratchDatabase(false);
  try {
    const {pool} = db;
    await pool.query(`
      CREATE TABLE audit_logs(actor_id uuid,entity_type text,entity_id uuid,action text,after_data jsonb);
      CREATE TABLE order_items(id uuid PRIMARY KEY, shop_order_id uuid, perishable boolean);
      CREATE TABLE delivery_returns(item_id uuid PRIMARY KEY,attempt_id uuid,state text,
        escalated_at timestamptz,confirmed_at timestamptz,confirmed_by uuid);`);
    const attempt=randomUUID(), a=randomUUID(), b=randomUUID();
    const items=Array.from({length:5},()=>randomUUID());
    for(const [index,id] of items.entries()){
      await pool.query('INSERT INTO order_items VALUES($1,$2,$3)',[id,index===2?b:a,index===3]);
      await pool.query("INSERT INTO delivery_returns VALUES($1,$2,'pending',$3)",[id,attempt,index===4?null:new Date()]);
    }
    const confirm=(shopOrderId?:string,itemIds?:string[])=>{
      const actor=randomUUID();
      return auditedChange(pool,actor,'delivery_attempt',attempt,'admin.returns.confirm',
        c=>adminConfirmReturned(c,attempt,actor,new Date(),{shopOrderId,itemIds,reason:'Confirmed by seller'}));
    };
    await expect(confirm()).rejects.toThrow();
    for(const other of [0,2,3,4]){
      await expect(confirm(a,[items[0]!,items[other]!])).rejects.toThrow();
    }
    expect((await pool.query("SELECT * FROM delivery_returns WHERE state='returned'")).rowCount).toBe(0);
    const race=await Promise.allSettled([confirm(a,[items[0]!]),confirm(a,[items[0]!])]);
    expect(race.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    await expect(confirm(a)).resolves.toMatchObject({items:[items[1]]});
    await expect(confirm()).rejects.toThrow();
    expect((await pool.query("SELECT * FROM delivery_returns WHERE state='pending'")).rowCount).toBe(3);
    await expect(confirm(b)).resolves.toMatchObject({items:[items[2]]});
    expect((await pool.query('SELECT * FROM audit_logs')).rowCount).toBe(3);
  } finally { await db.cleanup(); }
});

it('preserves the refusal reason on final cancellation after perishable disposal', async()=>{
  const db=await createScratchDatabase(false);
  try {
    await db.pool.query(`
      CREATE TABLE settings(key text,value int);
      INSERT INTO settings VALUES('failed.return_confirm_hours',24);
      CREATE TABLE orders(id int PRIMARY KEY,status text,cancelled_at timestamptz,cancel_reason text);
      CREATE TABLE deliveries(id int,order_id int,status text,mode text);
      CREATE TABLE delivery_attempts(id int,delivery_id int,status text,resolved_at timestamptz,
        retry_until timestamptz,retry_paid_at timestamptz,failure_kind text);
      CREATE TABLE shop_orders(order_id int,status text);
      CREATE TABLE delivery_returns(attempt_id int,item_id int,state text,created_at timestamptz,escalated_at timestamptz);
      CREATE TABLE order_items(id int,line_total_paise int,perishable boolean);
      INSERT INTO orders VALUES(1,'placed'),(2,'placed');
      INSERT INTO deliveries VALUES(1,1,'failed','on_demand'),(2,2,'failed','on_demand');
      INSERT INTO delivery_attempts(id,delivery_id,status,failure_kind) VALUES
        (1,1,'failed_customer_unavailable','refused'),(2,2,'failed_customer_unavailable','unavailable');
      INSERT INTO order_items VALUES(1,500,true),(2,500,true);
      INSERT INTO delivery_returns VALUES(1,1,'disposed'),(2,2,'disposed');`);
    await recoverReturns(db.pool);
    expect((await db.pool.query('SELECT cancel_reason FROM orders ORDER BY id')).rows)
      .toEqual([{cancel_reason:'Customer refused delivery'},{cancel_reason:'Customer unavailable'}]);
  } finally { await db.cleanup(); }
});

it('requires driver login for reading and submitting problem reports',async()=>{
  const db=await createScratchDatabase();
  try {
    const authTokenPepper='test-driver-session-pepper-0123456789';
    const app=db.registerApp(await buildApp({pool:db.pool,corsOrigin:'http://localhost:3000',
      otpPepper:'test-otp-pepper-0123456789abcdef',authTokenPepper,logLevel:'silent',
      nowFn:Date.now,paymentGateway:new MockGateway(generateOpaqueToken())}));
    const token=generateOpaqueToken();
    const uid=(await db.pool.query("INSERT INTO users(phone,email,email_verified_at) VALUES('+919000003001','test@example.invalid',now()) RETURNING id")).rows[0].id;
    await db.pool.query("INSERT INTO driver_profiles(user_id,vehicle_type,bag_capacity_units,status) VALUES($1,'bike',3,'approved')",[uid]);
    await db.pool.query("INSERT INTO device_sessions(user_id,device_id_hash,refresh_hash,expires_at) VALUES($1,'abc',$2,now()+interval '1 hour')",
      [uid,hmacSha256Hex(authTokenPepper,token)]);
    const url='/driver/trips/'+randomUUID()+'/problems';
    const headers={authorization:'Bearer '+token};
    expect((await app.inject({url,headers})).statusCode).toBe(403);
    expect((await app.inject({url,headers,method:'POST',payload:{category:'other',note:'Broken chain'}})).statusCode).toBe(403);
    await db.pool.query('UPDATE device_sessions SET password_login_at=now() WHERE user_id=$1',[uid]);
    expect((await app.inject({url,headers})).statusCode).toBe(200);
  } finally { await db.cleanup(); }
});
