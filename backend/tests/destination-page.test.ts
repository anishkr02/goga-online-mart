import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { runManualDriverPayouts } from '../src/routes/manual-driver-payouts.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';
import { adminSession } from './helpers/admin.js';
import { loadEnv } from '../src/config/env.js';
import { MockGateway } from '../src/services/gateway.js';
const PEPPER='fixture-auth-pepper-0123456789';
const KEY='ab'.repeat(32); // Synthetic test value only.
const base='/admin/driver-payouts';
describe('manual driver payout pilot (real Postgres, no transfers)',()=>{
  let db: ScratchDatabase,app: FastifyInstance, now: number;
  let driverId:string, otherId:string, adminId:string;
  let driverToken:string,otherToken:string,adminToken:string;
  async function addDriver(phone:string){
    const uid=(await db.pool.query("INSERT INTO users(phone,email,email_verified_at,full_name) VALUES($1,$2,$3,'Fixture driver') RETURNING id",[phone,phone.slice(-10)+'@example.invalid',new Date(now)])).rows[0].id;
    await db.pool.query("INSERT INTO driver_profiles(user_id,vehicle_type,bag_capacity_units,status) VALUES($1,'cycle',1,'approved')",[uid]);
    const token=generateOpaqueToken();
    await db.pool.query("INSERT INTO device_sessions(user_id,device_id_hash,refresh_hash,password_login_at,expires_at,audience) VALUES($1,'fixture',$2,$3,$4,'driver')",[uid,hmacSha256Hex(PEPPER,token),new Date(now),new Date(now+86400000)]);
    return {uid,token};
  }
  const options=()=>({pool:db.pool,authTokenPepper:PEPPER,otpPepper:'fixture-otp-pepper-0123456789',corsOrigin:'http://localhost:3000',nowFn:()=>now,logLevel:'silent'});
  beforeEach(async()=>{
    db=await createScratchDatabase(true);
    now=Date.parse('2026-12-22T16:00:00Z'); // 21:30 IST, cutoff 21:00.
    const d=await addDriver('+919876500001'),other=await addDriver('+919876500002');
    driverId=d.uid;driverToken=d.token;otherId=other.uid;otherToken=other.token;
    adminId=(await db.pool.query("INSERT INTO users(phone) VALUES('+919876500003') RETURNING id")).rows[0].id;
    adminToken=await adminSession(db.pool,PEPPER,adminId,now);
    app=db.registerApp(await buildApp({...options(),manualDriverPayoutKey:KEY}));
  });
  afterEach(async()=>{await db?.cleanup()});
  const req=(method:'GET'|'POST'|'PUT',url:string,token:string,payload?:object)=>
    app.inject({method,url,headers:{authorization:'Bearer '+token},...(payload?{payload}:{})});
  async function earning(amount:number,uid=driverId,at=now-3600000){
    return (await db.pool.query("INSERT INTO driver_earnings(driver_id,kind,amount_paise,created_at) VALUES($1,'adjustment',$2,$3) RETURNING id",[uid,amount,new Date(at)])).rows[0].id;
  }
  async function submit(token=driverToken,previous:string|null=null){
    const r=await req('PUT','/driver/payout-destination',token,{kind:'bank',previous,holderName:'Fixture holder',accountNumber:'000000123456',ifsc:'TEST0000000'});
    expect(r.statusCode,r.body).toBe(200);return r.json().id as string;
  }
  async function verify(id:string,reference='EVIDENCE001'){
    const r=await req('POST','/admin/driver-payout-destinations/'+id+'/decision',adminToken,{action:'verify',method:'bank_evidence',reference,confirmedOwner:true,reason:'Fixture ownership evidence reviewed'});
    expect(r.statusCode,r.body).toBe(200);
  }

  it('caps payout pages and pages pending drivers independently of statements', async()=>{
    for (const path of ['/admin/driver-payouts','/admin/driver-payout-destinations']) {
      expect((await req('GET',path+'?limit=31',adminToken)).statusCode).toBe(400);
    }
    await earning(50000);
    await earning(60000,otherId);
    const load = async (query:string) => {
      const res=await req('GET','/admin/driver-payouts?limit=1&'+query,adminToken);
      expect(res.statusCode,res.body).toBe(200);
      return res.json().pending as {driverId:string}[];
    };
    const first=await load('offset=0');
    const second=await load('offset=1');
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect([first[0]!.driverId,second[0]!.driverId].sort()).toEqual([driverId,otherId].sort());
    expect(await load('offset=1&pendingOffset=0')).toEqual(first);
    expect(await load('offset=0&pendingOffset=2')).toEqual([]);
  });

  it('finds a verified destination beyond the first 30 without exposing other drivers', async()=>{
    const id=await submit();
    await verify(id);
    for(let i=0;i<30;i++) await submit((await addDriver('+91987651'+String(i).padStart(4,'0'))).token);
    const path='/admin/driver-payout-destinations?limit=30';
    expect((await req('GET',path,adminToken)).json()).toHaveLength(30);
    expect((await req('GET',path+'&offset=30',adminToken)).json()).toMatchObject([{id}]);
    const found=await req('GET',path+'&driverIds='+driverId,adminToken);
    expect(found.json()).toMatchObject([{id,driverId}]);
    expect(found.json()[0]).not.toHaveProperty('accountNumber');
    expect((await req('GET',path+'&driverIds=bad',adminToken)).statusCode).toBe(400);
  });
});
