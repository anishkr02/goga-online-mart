import { CustomerAuthService } from '../src/services/customer-auth.js';
import { SettingsService } from '../src/services/settings.js';
import { AdminAccess } from '../src/services/admin-access.js';
import type { FastifyInstance } from 'fastify';
import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken } from '../src/services/crypto.js';
import { MockGateway } from '../src/services/gateway.js';
import { adminSession } from './helpers/admin.js';
import { createScratchDatabase,type ScratchDatabase } from './helpers/db.js';

const pepper='synthetic-customer-auth-test-pepper';
const phone='+919876541221';
const password='A long synthetic test passphrase 42!';
const pin='4286';
const body={phone,confirmPhone:phone,fullName:'Synthetic Customer',password,pin,deviceId:'customer-browser-1'};
describe('Customer password registration (isolated PostgreSQL)',()=>{
  let db:ScratchDatabase,app:FastifyInstance,now:number;
  let sms:string[];
  beforeEach(async()=>{
    db=await createScratchDatabase(true);now=Date.now();sms=[];
    app=db.registerApp(await buildApp({pool:db.pool,corsOrigin:'http://localhost:3000',otpPepper:pepper,
      authTokenPepper:pepper,logLevel:'silent',nowFn:()=>now,
      paymentGateway:new MockGateway(generateOpaqueToken()),smsSender:{async sendOtp(_phone,code){sms.push(code);}}}));
  });
  afterEach(async()=>{await db.cleanup()});
  const auth=(token:string)=>({authorization:'Bearer '+token});
  const post=(url:string,payload:unknown,token?:string)=>app.inject({method:'POST',url,payload,headers:token?auth(token):{}});
  const register=async(extra:Record<string,unknown>={})=>{
    const res=await post('/auth/customer/register',{...body,...extra});
    expect(res.statusCode,res.body).toBe(201);
    return res.json<{token:string;deviceToken:string;expiresAt:string;user:{id:string;phone:string;phoneVerified:boolean}}>();
  };
  const admin=async()=>{
    const actor=(await db.pool.query("INSERT INTO users(phone) VALUES('+919876541299') RETURNING id")).rows[0].id;
    return {actor,token:await adminSession(db.pool,pepper,actor,now)};
  };
  it('requires matching numbers, hashes credentials, creates unverified customer and prevents duplicate takeover',async()=>{
    expect((await post('/auth/customer/register',{...body,confirmPhone:'9876541222'})).statusCode).toBe(400);
    const u=await register({confirmPhone:'98765-41221'});
    expect(u.user).toMatchObject({phone,phoneVerified:false});
    expect(sms).toEqual([]);
    const stored=(await db.pool.query(`SELECT a.password_hash,d.pin_hash,d.device_key_hash,ds.refresh_hash,u.phone_verified_at,u.password_hash AS driver_password
      FROM customer_auth_accounts a JOIN users u ON u.id=a.user_id JOIN device_sessions ds ON ds.user_id=u.id
      JOIN customer_auth_devices d ON d.session_id=ds.id WHERE u.id=$1`,[u.user.id])).rows[0];
    expect(stored.password_hash).toMatch(/^\$argon2id\$/);
    expect(stored.pin_hash).toMatch(/^\$argon2id\$/);
    expect(stored.device_key_hash).not.toBe(u.deviceToken);expect(stored.refresh_hash).not.toBe(u.token);
    expect(stored.phone_verified_at).toBeNull();expect(stored.driver_password).toBeNull();
    expect((await post('/auth/customer/register',{...body,password:'Another passphrase of length 9!'})).statusCode).toBe(409);
    expect((await app.inject({url:'/auth/customer/status',headers:auth(u.token)})).json().phoneVerified).toBe(false);
    expect((await app.inject({url:'/auth/me',headers:auth(u.token)})).json().roles).toEqual(['customer']);
    expect((await post('/auth/otp/request',{phone,purpose:'signup'})).statusCode).toBe(200);
    expect(sms).toEqual([]);
    expect((await post('/auth/otp/verify',{phone,purpose:'signup',code:'123456',deviceId:'other-device'})).statusCode).toBe(401);
    // Legacy account is never overwritten by unverified registration.
    const legacy='+919876541222';
    await db.pool.query('INSERT INTO users(phone,phone_verified_at,full_name) VALUES($1,now(),$2)',[legacy,'Existing']);
    expect((await post('/auth/customer/register',{...body,phone:legacy,confirmPhone:legacy})).statusCode).toBe(409);
    expect((await db.pool.query('SELECT full_name FROM users WHERE phone=$1',[legacy])).rows[0].full_name).toBe('Existing');
  });
  it('prevents an already-issued OTP from claiming a new password account and serializes duplicate signup',async()=>{
    await post('/auth/otp/request',{phone,purpose:'signup'});
    expect(sms.length).toBe(1);
    const responses=await Promise.all([post('/auth/customer/register',body),post('/auth/customer/register',body)]);
    expect(responses.map(r=>r.statusCode).sort()).toEqual([201,409]);
    expect((await post('/auth/otp/verify',{phone,code:sms[0],purpose:'signup',deviceId:'legacy-device'})).statusCode).toBe(401);
    expect((await db.pool.query('SELECT phone_verified_at FROM users WHERE phone=$1',[phone])).rows[0].phone_verified_at).toBeNull();
  });
  it('quick login needs secret plus PIN, rotates both tokens and denies seller/driver access and revoked sessions',async()=>{
    const u=await register();
    expect((await post('/auth/customer/login/pin',{deviceToken:generateOpaqueToken(),pin})).statusCode).toBe(401);
    const res=await post('/auth/customer/login/pin',{deviceToken:u.deviceToken,pin});
    expect(res.statusCode,res.body).toBe(200);
    const next=res.json<{token:string;deviceToken:string}>();
    expect(next.token).not.toBe(u.token);expect(next.deviceToken).not.toBe(u.deviceToken);
    expect((await app.inject({url:'/auth/me',headers:auth(u.token)})).statusCode).toBe(401);
    expect((await post('/auth/customer/login/pin',{deviceToken:u.deviceToken,pin})).statusCode).toBe(401);
    await db.pool.query(`INSERT INTO shops(seller_user_id,name,address_text,lat,lng,is_open,onboarding_status)
      VALUES($1,'Fixture shop','Test address',27.5,94.5,true,'approved')`,[u.user.id]);
    expect((await app.inject({url:'/auth/me',headers:auth(next.token)})).json().roles).toEqual(['customer']);
    expect((await app.inject({url:'/seller/shop',headers:auth(next.token)})).statusCode).toBe(403);
    expect((await app.inject({url:'/driver/offboarding',headers:auth(next.token)})).statusCode).toBe(403);
    expect((await post('/auth/logout',{},next.token)).statusCode).toBe(200);
    expect((await post('/auth/customer/login/pin',{deviceToken:next.deviceToken,pin})).statusCode).toBe(401);
    const fresh=await post('/auth/customer/login',{phone,password,deviceId:'new-browser'});
    expect(fresh.statusCode,fresh.body).toBe(200);expect(fresh.json().deviceToken).toBeNull();
  });
  it('serializes simultaneous PIN and password logins without leaving old credentials valid',async()=>{
    const u=await register();
    const [quick,fresh]=await Promise.all([
      post('/auth/customer/login/pin',{deviceToken:u.deviceToken,pin}),
      post('/auth/customer/login',{phone,password,deviceId:body.deviceId,pin})
    ]);
    expect(fresh.statusCode,fresh.body).toBe(200);
    expect([200,401]).toContain(quick.statusCode);
    expect((await post('/auth/customer/login/pin',{deviceToken:u.deviceToken,pin})).statusCode).toBe(401);
    expect((await app.inject({url:'/auth/me',headers:auth(fresh.json().token)})).statusCode).toBe(200);
  });
  it('locks trusted-device PIN attempts and requires password reauthentication after PIN failure',async()=>{
    const u=await register();
    for(let i=0;i<5;i++) expect((await post('/auth/customer/login/pin',{deviceToken:u.deviceToken,pin:'9999'})).statusCode).toBe(i===4?429:401);
    expect((await post('/auth/customer/login/pin',{deviceToken:u.deviceToken,pin})).statusCode).toBe(401);
    const fresh=await post('/auth/customer/login',{phone,password,deviceId:body.deviceId,pin});
    expect(fresh.statusCode,fresh.body).toBe(200);expect(fresh.json().deviceToken).not.toBe(u.deviceToken);
  });
  it('matches the first operator sender and challenge once before issuing an invite',async()=>{
    const u=await register();
    const v=(await post('/auth/customer/phone-verification',{},u.token)).json();
    const svc=new CustomerAuthService(db.pool,new SettingsService(db.pool,()=>now),pepper,()=>now);
    const verify=(sender=phone)=>svc.verifyFirstOperator(u.user.id,sender,v.code);
    await expect(verify('+919876541222')).rejects.toThrow();
    await expect(verify()).resolves.toEqual({ok:true});
    await expect(verify()).rejects.toThrow();
    const invite=await new AdminAccess(db.pool,pepper,'ab'.repeat(32)).invite(null,u.user.id,'first@example.test','super');
    expect(invite.token).toBeTruthy();
  });
  it('disables CLI phone approval after first admin enrollment',async()=>{
    const u=await register();
    const v=(await post('/auth/customer/phone-verification',{},u.token)).json();
    await admin();
    const svc=new CustomerAuthService(db.pool,new SettingsService(db.pool,()=>now),pepper,()=>now);
    await expect(svc.verifyFirstOperator(u.user.id,phone,v.code)).rejects.toThrow();
    expect((await db.pool.query('SELECT phone_verified_at FROM users WHERE id=$1',[u.user.id])).rows[0].phone_verified_at).toBeNull();
  });
  it('requires manual matched sender and code with fresh admin, audits verification, expires and consumes challenges',async()=>{
    const u=await register(),a=await admin();
    const r=await post('/auth/customer/phone-verification',{},u.token);expect(r.statusCode,r.body).toBe(200);
    const v=r.json<{id:string;code:string;expiresAt:string}>();
    expect((await db.pool.query('SELECT code_hash FROM customer_phone_verifications WHERE id=$1',[v.id])).rows[0].code_hash).not.toBe(v.code);
    expect((await post('/auth/customer/phone-verification',{},u.token)).statusCode).toBe(429);
    expect((await app.inject({url:'/admin/customer-phone-verifications',headers:auth(u.token)})).statusCode).toBe(403);
    const queue=await app.inject({url:'/admin/customer-phone-verifications',headers:auth(a.token)});
    expect(queue.statusCode,queue.body).toBe(200);expect(queue.json()[0]).toMatchObject({id:v.id,phone});expect(queue.json()[0].code).toBeUndefined();
    const url='/admin/customer-phone-verifications/'+v.id+'/approve';
    expect((await post(url,{senderPhone:phone,code:v.code},u.token)).statusCode).toBe(403);
    expect((await post(url,{senderPhone:'9876541222',code:v.code},a.token)).statusCode).toBe(409);
    expect((await post(url,{senderPhone:phone,code:v.code==='000000'?'111111':'000000'},a.token)).statusCode).toBe(409);
    expect((await post(url,{senderPhone:phone,code:v.code},a.token)).statusCode).toBe(200);
    expect((await post(url,{senderPhone:phone,code:v.code},a.token)).statusCode).toBe(409);
    expect((await app.inject({url:'/auth/customer/status',headers:auth(u.token)})).json().phoneVerified).toBe(true);
    expect((await db.pool.query("SELECT count(*)::int AS cnt FROM audit_logs WHERE action='admin.customer_phone.verify' AND entity_id=$1",[v.id])).rows[0].cnt).toBe(1);
    const other=await register({phone:'9876541223',confirmPhone:'9876541223',deviceId:'browser-other'});
    const expired=(await post('/auth/customer/phone-verification',{},other.token)).json();
    now+=25*60*60_000;
    const laterAdmin=(await db.pool.query("INSERT INTO users(phone) VALUES('+919876541298') RETURNING id")).rows[0].id;
    const later=await adminSession(db.pool,pepper,laterAdmin,now);
    expect((await post('/admin/customer-phone-verifications/'+expired.id+'/approve',{senderPhone:'9876541223',code:expired.code},later)).statusCode).toBe(409);
  });
  it('lets an unverified customer create an order and initiate prepaid checkout using the synthetic gateway',async()=>{
    const u=await register();
    await db.pool.query(`INSERT INTO zones(name,polygon,max_distance_window_m,max_distance_on_demand_m)
      VALUES('Area',$1::jsonb,7000,8000)`,[JSON.stringify({type:'Polygon',coordinates:[[[94,27],[95,27],[95,28],[94,28],[94,27]]]})]);
    const seller=(await db.pool.query("INSERT INTO users(phone) VALUES('+919876541225') RETURNING id")).rows[0].id;
    const shop=(await db.pool.query(`INSERT INTO shops(seller_user_id,name,address_text,lat,lng,is_open,onboarding_status)
      VALUES($1,'Shop','Test address',27.5,94.5,true,'approved') RETURNING id`,[seller])).rows[0].id;
    const productId=(await db.pool.query(`INSERT INTO products(shop_id,category_id,name,price_paise)
      SELECT $1,id,'Item',30000 FROM categories WHERE slug='pharmacy' RETURNING id`,[shop])).rows[0].id;
    await db.pool.query('UPDATE inventory SET quantity_available=10');
    const cart={deliveryLat:27.5,deliveryLng:94.5,items:[{productId,qty:1}]};
    const q=await post('/quotes',{...cart,mode:'on_demand'},u.token);expect(q.statusCode,q.body).toBe(200);
    const o=await app.inject({method:'POST',url:'/orders',headers:{...auth(u.token),'idempotency-key':generateOpaqueToken().slice(0,20)},
      payload:{...cart,quoteId:q.json().quoteId,deliveryAddressText:'Near market'}});
    expect(o.statusCode,o.body).toBe(201);
    const pay=await post('/orders/'+o.json().orderId+'/pay',{},u.token);expect(pay.statusCode,pay.body).toBe(200);
    expect((await db.pool.query('SELECT phone_verified_at FROM users WHERE id=$1',[u.user.id])).rows[0].phone_verified_at).toBeNull();
  });
});
