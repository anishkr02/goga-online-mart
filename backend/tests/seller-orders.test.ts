import {recoverReturns} from '../src/services/recovery.js';
import { dispatch } from '../src/services/dispatch.js';
import { adminSession } from './helpers/admin.js';
import { SellerOrders } from '../src/services/seller-orders.js';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { MockGateway } from '../src/services/gateway.js';
import { RefundService } from '../src/services/refunds.js';
import { SettingsService } from '../src/services/settings.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const PEPPER = 'test-auth-pepper-0123456789abcdef';
const POINT = { lat: 27.5, lng: 94.5 };

describe('seller order lifecycle (real Postgres)', () => {
  let db: ScratchDatabase;
  let app: FastifyInstance;
  let gateway: MockGateway;
  let refunds: RefundService;
  let nowMs: number;
  let token: string;
  let productId: string;
  let second: string | undefined;
  let service: SellerOrders;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
    nowMs = Date.now();
    gateway = new MockGateway(generateOpaqueToken());
    await db.pool.query(
      `INSERT INTO zones (name, polygon, max_distance_window_m, max_distance_on_demand_m)
       VALUES ('Area', $1::jsonb, 7000, 8000)`,
      [
        JSON.stringify({
          type: 'Polygon',
          coordinates: [
            [
              [94, 27],
              [95, 27],
              [95, 28],
              [94, 28],
              [94, 27],
            ],
          ],
        }),
      ],
    );
    const users = await db.pool.query<{ id: string }>(
      `INSERT INTO users (phone) VALUES ('+919876511111'), ('+919876522222') RETURNING id`,
    );
    token = generateOpaqueToken();
    await db.pool.query(
      `INSERT INTO device_sessions (user_id, device_id_hash, refresh_hash, expires_at)
       VALUES ($1, 'd', $2, $3)`,
      [users.rows[0]!.id, hmacSha256Hex(PEPPER, token), new Date(nowMs + 86_400_000)],
    );
    const shop = await db.pool.query<{ id: string }>(
      `INSERT INTO shops (seller_user_id, name, address_text, lat, lng, is_open, onboarding_status)
       VALUES ($1, 'Shop', 'Test', $2, $3, true, 'approved') RETURNING id`,
      [users.rows[1]!.id, POINT.lat, POINT.lng],
    );
    const product = await db.pool.query<{ id: string }>(
      `INSERT INTO products (shop_id, category_id, name, price_paise)
       SELECT $1, id, 'Item', 30000 FROM categories WHERE slug = 'pharmacy' RETURNING id`,
      [shop.rows[0]!.id],
    );
    productId = product.rows[0]!.id;
    await db.pool.query('UPDATE inventory SET quantity_available = 10');
    app = db.registerApp(
      await buildApp({
        pool: db.pool,
        corsOrigin: 'http://localhost:3000',
        otpPepper: 'test-otp-pepper-0123456789abcdef',
        authTokenPepper: PEPPER,
        logLevel: 'silent',
        nowFn: () => nowMs,
        paymentGateway: gateway,
      }),
    );
    refunds = new RefundService(db.pool, gateway, () => nowMs);
    second = undefined;
    service = new SellerOrders(db.pool, new SettingsService(db.pool), refunds, () => nowMs);
  });

  afterEach(async () => {
    await db.cleanup();
  });

  const auth = () => ({ authorization: `Bearer ${token}` });

  async function placeAndStart() {
    const body = {
      deliveryLat: POINT.lat,
      deliveryLng: POINT.lng,
      items: [{ productId, qty: 2 }, ...(second ? [{ productId: second, qty: 1 }] : [])],
    };
    const quote = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: auth(),
      payload: { ...body, mode: 'on_demand' },
    });
    const order = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: { ...auth(), 'idempotency-key': generateOpaqueToken().slice(0, 20) },
      payload: { ...body, quoteId: quote.json().quoteId, deliveryAddressText: 'Near market' },
    });
    const orderId = order.json<{ orderId: string }>().orderId;
    const pay = await app.inject({
      method: 'POST',
      url: `/orders/${orderId}/pay`,
      headers: auth(),
    });
    expect(pay.statusCode).toBe(200);
    return { orderId, ...pay.json<{ gatewayOrderId: string; amountPaise: number }>() };
  }

  function webhook(event: Record<string, unknown>, signature?: string | null) {
    const raw = JSON.stringify(event);
    const sig = signature === undefined ? gateway.sign(raw) : signature;
    return app.inject({
      method: 'POST',
      url: '/webhooks/payments',
      headers: {
        'content-type': 'application/json',
        ...(sig === null ? {} : { 'x-webhook-signature': sig }),
      },
      payload: raw,
    });
  }

  const captured = (
    o: { gatewayOrderId: string; amountPaise: number },
    over: Record<string, unknown> = {},
  ) => ({
    eventId: 'evt-1',
    type: 'captured',
    gatewayOrderId: o.gatewayOrderId,
    gatewayPaymentId: 'pay-1',
    amountPaise: o.amountPaise,
    ...over,
  });

  async function placedOrder() {
    const o = await placeAndStart();
    expect((await webhook(captured(o))).json()).toEqual({ result: 'confirmed' });
    return o;
  }

  async function prepare(role = 'owner') {
    const o = await placedOrder();
    const row = (
      await db.pool.query(
        'SELECT so.id,so.shop_id FROM shop_orders so JOIN order_items i ON i.shop_order_id=so.id WHERE i.product_id=$1',
        [productId],
      )
    ).rows[0];
    await db.pool.query(
      "INSERT INTO shop_members(shop_id,user_id,member_role) SELECT $1,id,$2 FROM users WHERE phone='+919876511111'",
      [row.shop_id, role],
    );
    return { ...o, id: row.id, shopId: row.shop_id };
  }
  const call = (id: string, action: string) =>
    app.inject({
      method: 'POST',
      url: '/seller/orders/' + id + '/' + action,
      headers: auth(),
      payload: ['reject', 'cancel'].includes(action) ? { reason: 'Sold out' } : {},
    });
  const one = async (sql: string) => (await db.pool.query(sql)).rows[0];
  async function courier(i: number, offset = 0) {
    const raw = generateOpaqueToken();
    const uid = (
      await db.pool.query(
        'INSERT INTO users(phone,email,email_verified_at) VALUES($1,$2,now()) RETURNING id',
        ['+91900000300' + i, 'test' + i + '@example.invalid'],
      )
    ).rows[0].id;
    await db.pool.query(
      "INSERT INTO driver_profiles(user_id,vehicle_type,bag_capacity_units,status) VALUES($1,'bike',3,'approved')",
      [uid],
    );
    await db.pool.query(
      "INSERT INTO device_sessions(user_id,device_id_hash,refresh_hash,expires_at,password_login_at) VALUES($1,'abc',$2,$3,now())",
      [uid, hmacSha256Hex(PEPPER, raw), new Date(nowMs + 86400000)],
    );
    const headers = { authorization: 'Bearer ' + raw };
    const locate = () =>
      app.inject({
        method: 'PUT',
        url: '/driver/availability',
        headers,
        payload: {
          ...POINT,
          lat: POINT.lat + offset,
          accuracyM: 10,
          capturedAt: new Date(nowMs).toISOString(),
          mocked: false,
        },
      });
    expect((await locate()).statusCode).toBe(200);
    const work = async () => {
      const r = await app.inject({ method: 'GET', url: '/driver/work', headers });
      expect(r.statusCode, r.body).toBe(200);
      return r.json();
    };
    const post = (path: string, payload = {}) =>
      app.inject({ method: 'POST', url: '/driver/' + path, headers, payload });
    return { uid, locate, work, post, headers };
  }
  const tick = () => dispatch(db.pool, () => nowMs);
 const request=(url:string,method:'GET'|'POST'|'PUT'|'DELETE'='GET',body?:object,headers=auth())=>app.inject({url,method,headers,...(body?{payload:body}:{})});
  async function verifyFixture(){
    const d=await courier(1),other=await courier(2);
    const admin={authorization:'Bearer '+await adminSession(db.pool,PEPPER,other.uid,nowMs)};
    const path='/driver/verification';
    const me=async()=>{const res=await request(path,'GET',undefined,d.headers);expect(res.statusCode,res.body).toBe(200);return res.json()};
    const image=Buffer.concat([Buffer.from([255,216]),Buffer.alloc(100,11),Buffer.from([255,217])]).toString('base64');
    const tomorrow=new Date(nowMs+86400000).toISOString().slice(0,10);
    const docs=['photo','id_proof','licence','vehicle_registration'].map(type=>({type,image,expiry:tomorrow}));
    const submit=async(documents=docs)=>request(path,'PUT',{version:(await me()).profile.version,vehicleNumber:'TEST01',documents},d.headers);
    const decide=(action:string,version:string)=>request('/admin/driver-reviews/'+d.uid+'/decision','POST',{version,action,reason:'Sample review'},admin);
    return {d,other,admin,me,docs,submit,decide,image};
  }
  it('checks all samples, encrypts images, requires re-review and rejects stale decisions',async()=>{
    const {d,other,admin,me,docs,submit,decide,image}=await verifyFixture();
    expect((await submit(docs.slice(0,2))).statusCode).toBe(409);
    const res=await submit();expect(res.statusCode,res.body).toBe(200);
    const profile=(await me()).profile;
    expect(profile.documents[0].alert).toBe('due soon');
    expect((await d.locate()).statusCode).toBe(403);
    const url='/admin/driver-documents/'+profile.documents[0].id;
    expect((await request(url,'GET',undefined,other.headers)).statusCode).toBe(403);
    const stored=await one('select demo_image from driver_documents limit 1');
    expect(stored.demo_image.toString('base64')).not.toBe(image);
    const viewed=await request(url,'GET',undefined,admin);
    expect(viewed.json().image,viewed.body).toBe(image);
    expect((await decide('reject',profile.version)).statusCode).toBe(200);
    expect((await me()).profile.state).toBe('changes');
    expect((await submit()).statusCode).toBe(200);
    expect((await request(url,'GET',undefined,admin)).statusCode).toBe(404);
    expect((await decide('approve',profile.version)).statusCode).toBe(409);
    const version=(await me()).profile.version;
    const race=await Promise.all([decide('approve',version),decide('approve',version)]);
    expect(race.map(r=>r.statusCode).sort()).toEqual([200,409]);
    expect((await d.locate()).statusCode).toBe(200);
    const current=(await me()).profile;
    expect((await decide('suspend',current.version)).statusCode).toBe(200);
    expect((await d.locate()).statusCode).toBe(403);
    const suspended=(await request('/admin/driver-reviews?status=suspended','GET',undefined,admin)).json()[0];
    expect((await decide('reactivate',suspended.version)).statusCode).toBe(200);
    expect((await d.locate()).statusCode).toBe(200);
    await db.pool.query("UPDATE driver_documents SET expires_on='2020-01-01' WHERE doc_type='licence'");
    expect((await d.locate()).statusCode).toBe(403);
    expect((await request('/driver/availability','GET',undefined,d.headers)).json().online).toBe(false);
  });
  it('keeps assignments intact when a suspension would strand a customer',async()=>{
    const {d}=await assigned();
    const admin={authorization:'Bearer '+await adminSession(db.pool,PEPPER,d.uid,nowMs)};
    const version=(await request('/driver/verification','GET',undefined,d.headers)).json().profile.version;
    expect((await request('/admin/driver-reviews/'+d.uid+'/decision','POST',{version,action:'suspend',reason:'Test hold'},admin)).statusCode).toBe(409);
    expect((await d.work()).active).toBeTruthy();
  });
  it('uses only fictional destinations and invalidates previous mock verification',async()=>{
    const {d,admin,me}=await verifyFixture();
    const add=(kind:string,previous:string|null)=>request('/driver/demo-destination','PUT',{kind,previous},d.headers);
    const test=(id:string,result:string)=>request('/admin/demo-destinations/'+id+'/test','POST',{result},admin);
    expect((await add('bank',null)).statusCode).toBe(200);
    const {id}=(await me()).payout;
    expect((await test(id,'failed')).statusCode).toBe(200);
    expect((await me()).payout.failed).toBe(true);
    expect((await test(id,'success')).statusCode).toBe(200);
    expect((await me()).payout.reference).toBe('MOCK-'+id);
    expect((await test(id,'success')).statusCode).toBe(409);
    expect((await add('upi',id)).statusCode).toBe(200);
    expect((await me()).payout.verifiedAt).toBeNull();
    expect((await request('/admin/demo-destinations','GET',undefined,admin)).json()).toHaveLength(1);
    expect((await one('select count(*) from ledger_transactions')).count).toBe('0');
  });
  it('allows cycles without vehicle credentials and blocks expired replacements',async()=>{
    const {d,me,docs}=await verifyFixture();
    await db.pool.query("UPDATE driver_profiles SET vehicle_type='cycle',status='pending' WHERE user_id=$1",[d.uid]);
    const send=async(expiry:string|null)=>request('/driver/verification','PUT',{version:(await me()).profile.version,vehicleNumber:'',documents:docs.slice(0,2).map(x=>({...x,expiry}))},d.headers);
    expect((await send(null)).statusCode).toBe(200);
    const before=await me();
    expect((await send('2001-01-01')).statusCode).toBe(409);
    expect((await me()).profile.documents).toEqual(before.profile.documents);
  });
  it('carries a completed delivery into the closed IST period and labels overdue amounts',async()=>{
    const {o,d,trip,collect}=await assigned();
    await call(o.id,'ready');await collect();
    const code=(await request('/orders/'+o.orderId+'/delivery-code','POST')).json().code;
    expect((await d.post('trips/'+trip.id+'/deliver',{code})).statusCode).toBe(200);
    const next=new Date(new Date(nowMs+19800000).toISOString().slice(0,10)+'T17:31:00Z');
    if(+next-7260000<nowMs)next.setUTCDate(next.getUTCDate()+1);
    nowMs=+next;
    const admin={authorization:'Bearer '+await adminSession(db.pool,PEPPER,d.uid,nowMs)};
    const path='/admin/driver-settlements';
    const list=async()=>(await request(path,'GET',undefined,admin)).json();
    const {net,driverId,cutoff,fingerprint}= (await list()).pending[0];
    expect(net).toBe(trip.payPaise);
    expect((await request(path,'POST',{net,driverId,cutoff,fingerprint},admin)).statusCode).toBe(200);
    expect((await list()).batches[0].overdue).toBe(true);
    expect((await list()).pending).toEqual([]);
  });
  it('disables payment simulation without a mock gateway',async()=>{
    const {path,body,admin}=await settlementFixture();
    const disabled=db.registerApp(await buildApp({pool:db.pool,corsOrigin:'http://localhost:3000',otpPepper:PEPPER,authTokenPepper:PEPPER,logLevel:'silent',nowFn:()=>nowMs}));
    expect((await disabled.inject({url:path,method:'POST',headers:admin,payload:body})).statusCode).toBe(403);
    expect(await one('SELECT id FROM payouts')).toBeUndefined();
  });
  async function settlementFixture(){
    const d=await courier(1);
    const admin={authorization:'Bearer '+await adminSession(db.pool,PEPPER,d.uid,nowMs)};
    const path='/admin/driver-settlements';
    const cutoff=new Date(new Date(nowMs+19800000).toISOString().slice(0,10)+'T15:30:00Z');
    if(+cutoff>nowMs)cutoff.setUTCDate(cutoff.getUTCDate()-1);
    await db.pool.query(`INSERT INTO driver_earnings(driver_id,kind,amount_paise,created_at) VALUES
    ($1,'adjustment',5000,$2),($1,'adjustment',-500,$2),($1,'adjustment',4000,$2::timestamptz+interval '1 second')`,[d.uid,cutoff]);
    const list=()=>request(path,'GET',undefined,admin);
    const result=await list();expect(result.statusCode,result.body).toBe(200);
    const {driverId,net,fingerprint}=result.json().pending[0];
    const body={driverId,net,fingerprint,cutoff:cutoff.toISOString()};
    const create=()=>request(path,'POST',body,admin);
    const act=(id:string,action:string)=>request(path+'/'+id+'/decision','POST',action==='pay'?{action,expectedNet:net}:action==='fail'?{action,reason:'Mock decline'}:{action},admin);
    return {d,list,create,act,body,path,admin};
  }
  it('uses IST cutoff, prevents duplicate batches and pays exactly once after retry',async()=>{
    const {list,create,act,d}=await settlementFixture();
    expect((await list()).json().pending[0]).toMatchObject({count:2,gross:'5000',deductions:'500',net:'4500'});
    const results=await Promise.all([create(),create()]);
    expect(results.map(x=>x.statusCode).sort(),JSON.stringify(results.map(x=>x.body))).toEqual([200,409]);
    const {id}=results.find(x=>x.statusCode===200)!.json();
    expect((await act(id,'fail')).statusCode).toBe(200);
    expect((await act(id,'pay')).statusCode).toBe(409);
    expect((await act(id,'retry')).statusCode).toBe(200);
    const paid=await Promise.all([act(id,'pay'),act(id,'pay')]);
    expect(paid.map(x=>x.statusCode).sort()).toEqual([200,409]);
    const self=(await request('/driver/dashboard','GET',undefined,d.headers)).json();
    expect(self.payouts[0]).toMatchObject({status:'paid',reference:'MOCK-'+id,net:'4500',simulated:true});
    expect(self.payouts[0].lines).toHaveLength(2);
    expect(self.totals.unbatched).toBe('4000');
    const other=await courier(2);
    expect((await request('/driver/dashboard','GET',undefined,other.headers)).json().payouts).toEqual([]);
    expect(await one("SELECT count(*) entries,sum(debit_paise) dr,sum(credit_paise) cr FROM ledger_entries")).toEqual({entries:'4',dr:'9000',cr:'9000'});
    expect((await one("SELECT count(*) FROM audit_logs WHERE entity_type='payout'")).count).toBe('4');
  });
  it('blocks stale quotes, unverified sessions, unauthorized actors and nonpositive balances',async()=>{
    const {list,create,path,body,d}=await settlementFixture();
    expect((await request(path,'POST',body,d.headers)).statusCode).toBe(403);
    await db.pool.query('UPDATE driver_earnings SET amount_paise=-1000');
    expect((await create()).statusCode).toBe(409);
    expect((await list()).json().pending[0].net).toBe('-2000');
    await db.pool.query("UPDATE admin_sessions SET verified_at=verified_at-interval '1 hour'");
    expect((await create()).statusCode).toBe(403);
    expect(await one('SELECT id FROM payouts')).toBeUndefined();
  });
  it('rolls back a mismatched payout statement before settlement',async()=>{
    const {create,act}=await settlementFixture();
    const {id}=(await create()).json();
    await db.pool.query('UPDATE payout_lines SET amount_paise=amount_paise+1');
    expect((await act(id,'pay')).statusCode).toBe(409);
    expect((await one("SELECT status FROM payouts")).status).toBe('ready');
    expect((await one("SELECT count(*) FROM ledger_transactions")).count).toBe('1');
  });
 it('keeps profiles, devices and saved addresses scoped to the signed-in owner',async()=>{
 const stranger=await courier(1);
 expect((await request('/account/profile')).statusCode).toBe(200);
 expect((await request('/account/sessions')).json()).toHaveLength(1);
 const session=(await request('/account/sessions')).json()[0];
 expect((await request('/account/sessions/'+session.id,'DELETE',undefined,stranger.headers)).statusCode).toBe(404);
 const addr={label:'Home',addressText:'Market lane',landmark:'',...POINT,isDefault:true};
 const first=await request('/customer/addresses','POST',addr);
 expect(first.statusCode,first.body).toBe(200);
 const path='/customer/addresses/'+first.json().id;
 expect((await request(path,'PUT',addr,stranger.headers)).statusCode).toBe(404);
 expect((await request(path,'DELETE',undefined,stranger.headers)).statusCode).toBe(404);
 expect((await request(path,'PUT',{...addr,lat:1})).statusCode).toBe(409);
 await request('/customer/addresses','POST',{...addr,label:'Work'});
 const list=(await request('/customer/addresses')).json();
 expect(list.map((x:{isDefault:boolean})=>x.isDefault)).toEqual([true,false]);
 expect((await request(path,'DELETE')).statusCode).toBe(200);
 });
 it('separates wishlists, saved baskets, opt-in views and shop favourites',async()=>{
 const stranger=await courier(1);
 const url='/customer/saved/'+productId;
 for(const collection of ['wishlist','later','wishlist'])expect((await request(url,'PUT',{collection})).statusCode).toBe(200);
 const shop=(await one('select id from shops')).id;
 await request('/customer/favourites/'+shop,'PUT');
 const profile={displayName:'Test',language:'en',promotions:false,trackViews:true};
 const view='/customer/recent/'+productId;
 expect((await request(view,'PUT')).statusCode).toBe(409);
 expect((await request('/account/profile','PUT',{...profile,isAdmin:true})).statusCode).toBe(400);
 await request('/account/profile','PUT',profile);
 await request(view,'PUT');
 const data=(await request('/customer/saved')).json();
 expect(data.products).toHaveLength(2);
 expect(data.shops).toHaveLength(1);expect(data.recent).toHaveLength(1);
 expect((await request('/customer/saved','GET',undefined,stranger.headers)).json().products).toHaveLength(0);
 await request(url+'?collection=later','DELETE');
 await request('/account/profile','PUT',{...profile,trackViews:false});
 expect((await request('/customer/saved')).json().products).toHaveLength(1);
 expect((await request('/customer/saved')).json().recent).toHaveLength(0);
 await db.pool.query("UPDATE shops SET is_active=false");
 expect((await request('/customer/saved')).json()).toEqual({products:[],shops:[],recent:[]});
 });
 it('enforces driver sign-in, private trip and payment summaries and explanation ownership',async()=>{
 const a=await courier(1),b=await courier(2);
 expect((await request('/driver/dashboard')).statusCode).toBe(403);
 const pid=(await db.pool.query("INSERT INTO driver_penalties(driver_id,amount_paise) VALUES($1,2000) RETURNING id",[a.uid])).rows[0].id;
 const dashboard=await request('/driver/dashboard','GET',undefined,a.headers);
 expect(dashboard.statusCode,dashboard.body).toBe(200);expect(dashboard.json().penalties).toHaveLength(1);
 const path='penalties/'+pid+'/explain',body={explanation:'Road closed'};
 expect((await b.post(path,body)).statusCode).toBe(404);
 expect((await a.post(path,body)).statusCode).toBe(200);
 expect((await a.post(path,body)).statusCode).toBe(404);
 await db.pool.query("UPDATE device_sessions SET password_login_at=NULL WHERE user_id=$1",[a.uid]);
 expect((await request('/driver/dashboard','GET',undefined,a.headers)).statusCode).toBe(403);
 });
 it('recovers orders after checkout, hides other users and records one rating without changing pay',async()=>{
 const {o,d,trip,collect}=await assigned();
 const orders=async()=>(await request('/customer/orders')).json();
 expect((await orders())[0].canShowCode).toBe(false);
 expect((await request('/customer/orders','GET',undefined,d.headers)).json()).toHaveLength(0);
 const codeUrl='/orders/'+o.orderId+'/delivery-code';
 await call(o.id,'ready');await collect();
 expect((await orders())[0].canShowCode).toBe(true);
 expect((await request(codeUrl,'POST',{},d.headers)).statusCode).toBe(409);
 const code=(await request(codeUrl,'POST')).json().code;
 await d.post('trips/'+trip.id+'/deliver',{code});
 expect((await orders())[0].canShowCode).toBe(false);
 const path='/customer/orders/'+o.orderId+'/feedback',body={stars:2,comment:'',tags:['late']};
 expect((await request(path,'POST',{...body,tags:[]})).statusCode).toBe(400);
 expect((await request(path,'POST',body,d.headers)).statusCode).toBe(404);
 expect((await request(path,'POST',body)).statusCode).toBe(200);
 expect((await request(path,'POST',body)).statusCode).toBe(409);
 const stats=(await request('/driver/dashboard','GET',undefined,d.headers)).json();
 expect(stats.totals.lifetime).toBe(trip.payPaise);expect(stats.profile.ratings).toBe(1);
 expect((await request('/driver/history','GET',undefined,d.headers)).json()[0].status).toBe('completed');
 expect((await request('/customer/rewards')).statusCode).toBe(200);
 });
 it('allows operations to reply once without exposing support messages to other customers',async()=>{
 const d=await courier(1);
 const ticket=(await request('/customer/support','POST',{topic:'payment',message:'Please check my payment.'})).json();
 expect((await request('/customer/support','GET',undefined,d.headers)).json()).toHaveLength(0);
 const path='/admin/support/'+ticket.id+'/answer',body={response:'Checked'};
 expect((await request(path,'POST',body)).statusCode).not.toBe(200);
 const admin={authorization:'Bearer '+await adminSession(db.pool,PEPPER,d.uid,nowMs)};
 expect((await request('/admin/support','GET',undefined,admin)).json()).toHaveLength(1);
 expect((await request(path,'POST',body,admin)).statusCode).toBe(200);
 expect((await request(path,'POST',body,admin)).statusCode).toBe(404);
 expect((await request('/customer/support')).json()[0].response).toBe('Checked');
 });
 it('reoffers after missed check-in, respects responses and excludes collected trips',async()=>{
 const {d,trip}=await assigned();
 nowMs+=290000;
 expect((await d.post('trips/'+trip.id+'/check-in')).statusCode).toBe(200);
 nowMs+=20000;await tick();expect((await d.work()).active.id).toBe(trip.id);
 nowMs+=280000;await Promise.all([tick(),tick()]);
 expect((await d.work()).active).toBeNull();
 expect((await one("select count(*) from trips")).count).toBe('2');
 expect((await one("select count(*) from driver_penalties")).count).toBe('0');
 });
 it('requires fresh GPS and waiting before one review, never auto-fails or double credits',async()=>{
 const {d,o,trip,collect}=await assigned();
 await call(o.id,'ready');await collect();
 const act=(name:string)=>d.post('trips/'+trip.id+'/'+name);
 expect((await act('arrive')).statusCode).toBe(200);
 expect((await act('unavailable')).statusCode).toBe(409);
 nowMs+=600000;await tick();
 expect((await act('unavailable')).statusCode).toBe(409);
 expect((await d.locate()).statusCode).toBe(200);expect(+(await one('select updated_at from driver_locations_current')).updated_at).toBe(nowMs);const report=await act('unavailable');expect(report.statusCode,report.body).toBe(200);
 expect((await act('unavailable')).statusCode).toBe(409);
 expect((await d.work()).active.reported).toBe(true);
 expect((await one('select proof_ok from delivery_attempts')).proof_ok).toBe(false);
 const code=(await app.inject({method:'POST',url:'/orders/'+o.orderId+'/delivery-code',headers:auth()})).json().code;
 expect((await d.post('trips/'+trip.id+'/deliver',{code})).statusCode).toBe(200);
 expect((await one("select count(*) from driver_earnings")).count).toBe('1');
 });
  it('checks combined weight across two shops as one order and proceeds if the remaining seller cancels after pickup', async () => {
    const s =
      await one(`INSERT INTO shops(seller_user_id,name,address_text,lat,lng,is_open,onboarding_status)
 SELECT seller_user_id,'Second','Test',lat,lng,true,'approved' FROM shops RETURNING id`);
    second = (
      await db.pool.query(
        `INSERT INTO products(shop_id,category_id,name,price_paise)
 SELECT $1,category_id,'More',10000 FROM products RETURNING id`,
        [s.id],
      )
    ).rows[0].id;
    await db.pool.query('UPDATE inventory SET quantity_available=10');
    const o = await prepare();
    await db.pool.query(
      "INSERT INTO shop_members(shop_id,user_id,member_role) SELECT $1,id,'owner' FROM users WHERE phone='+919876511111'",
      [s.id],
    );
    const other = (await db.pool.query('SELECT id FROM shop_orders WHERE shop_id=$1', [s.id]))
      .rows[0].id;
    await call(o.id, 'accept');
    await call(o.id, 'ready');
    await call(other, 'accept');
    const d = await courier(1);
    await db.pool.query("UPDATE vehicle_config SET max_load_g=1 WHERE vehicle_type='bike'");
    await tick();
    expect((await d.work()).offers).toHaveLength(0);
    await db.pool.query("UPDATE vehicle_config SET max_load_g=15000 WHERE vehicle_type='bike'");
    await tick();
    const f = (await d.work()).offers[0];
    expect(f.bags).toBe(1);
    await d.post('offers/' + f.id + '/accept');
    const stop = (await d.work()).active.stops.find((s: { ready: boolean }) => s.ready);
    expect((await d.post('stops/' + stop.id + '/pickup')).statusCode).toBe(200);
    expect((await one('SELECT status FROM deliveries')).status).toBe('picked_up');
    expect((await call(other, 'cancel')).statusCode).toBe(200);
    expect((await d.work()).active.stops).toMatchObject([{ kind: 'dropoff', ready: true }]);
  });
  it('requires window readiness and uses two 120-second rounds', async () => {
    const o = await prepare();
    await db.pool.query("UPDATE orders SET mode='window',slot_start=$1,slot_end=$2", [
      new Date(nowMs + 600000),
      new Date(nowMs + 3600000),
    ]);
    const d = await courier(1);
    await call(o.id, 'accept');
    await tick();
    expect((await d.work()).offers).toHaveLength(0);
    await call(o.id, 'ready');
    await tick();
    expect(Date.parse((await d.work()).offers[0].expiresAt) - nowMs).toBe(120000);
    nowMs += 120000;
    await d.locate();
    await tick();
    expect(Date.parse((await d.work()).offers[0].expiresAt) - nowMs).toBe(120000);
  });
  it('excludes stale sessions and cycles outside their trip limit', async () => {
    const o = await prepare();
    await call(o.id, 'accept');
    const stale = await courier(1),
      cycle = await courier(2, 0.017);
    await db.pool.query("UPDATE driver_profiles SET vehicle_type='cycle' WHERE user_id=$1", [
      cycle.uid,
    ]);
    await db.pool.query('UPDATE orders SET delivery_lat=delivery_lat+0.01');
    nowMs += 60000;
    await cycle.locate();
    await tick();
    expect(await one('SELECT id FROM trip_offers')).toBeUndefined();
    await stale.locate();
    await tick();
    expect((await stale.work()).offers).toHaveLength(1);
  });
  async function operationsUser(){
    const actor=(await one('SELECT customer_id FROM orders')).customer_id;
    return {authorization:'Bearer '+await adminSession(db.pool,PEPPER,actor,nowMs)};
  }
  it('emergency release verifies quota and reoffers only once without a credit',async()=>{
    const {trip,d}=await assigned();
    nowMs+=121000;
    const admin=await operationsUser();
    const url='/admin/dispatch/'+trip.id+'/emergency-release';
    const body={driverId:d.uid,verified:true,decision:'exempt',reason:'Verified bicycle breakdown'};
    expect((await request(url,'POST',body,d.headers)).statusCode).toBe(403);
    const view=await request(url,'GET',undefined,admin);
    expect(view.json()).toMatchObject({used:0,cap:2,driverId:d.uid});
    expect(view.json().resetsAt).toMatch(/T18:30:00.000Z$/);
    expect((await request(url,'POST',{...body,verified:false},admin)).statusCode).toBe(400);
    const send=()=>request(url,'POST',body,admin);
    const results=await Promise.all([send(),send()]);
    expect(results.map(r=>r.statusCode).sort(),results.map(r=>r.body).join()).toEqual([200,409]);
    expect((await one("SELECT count(*) FROM audit_logs WHERE action='admin.dispatch.emergency_release'")).count).toBe('1');
    expect((await one("SELECT cancel_counts_against_driver FROM trips WHERE status='cancelled'")).cancel_counts_against_driver).toBe(false);
    expect((await one("SELECT count(*) FROM driver_earnings")).count).toBe('0');
    expect((await one("SELECT status FROM deliveries")).status).toBe('offered');
  });
  it('emergency release at cap needs an explicit decision and audits an override',async()=>{
    const {trip,d}=await assigned();
    nowMs+=121000;
    const admin=await operationsUser();
    await db.pool.query("UPDATE settings SET value='0' WHERE key='driver.emergency_monthly_cap'");
    const send=(decision:string,extra={})=>request('/admin/dispatch/'+trip.id+'/emergency-release','POST',
      {driverId:d.uid,verified:true,decision,reason:'Ambulance confirmed',...extra},admin);
    expect((await send('exempt')).statusCode).toBe(409);
    expect((await send('override')).statusCode).toBe(400);
    expect((await send('override',{overrideReason:'Hospital admission verified'})).statusCode).toBe(200);
    expect((await one("SELECT after_data FROM audit_logs WHERE action='admin.dispatch.emergency_release'")).after_data)
      .toMatchObject({decision:'override',overrideReason:'Hospital admission verified',counted:false});
  });
  it('unverified emergency release applies normal penalty rules and cannot skip an available exemption',async()=>{
    const {trip,d}=await assigned();
    nowMs+=121000;
    const admin=await operationsUser();
    const url='/admin/dispatch/'+trip.id+'/emergency-release';
    const base={driverId:d.uid,reason:'Driver could not continue'};
    expect((await request(url,'POST',{...base,verified:true,decision:'standard'},admin)).statusCode).toBe(409);
    expect((await request(url,'POST',{...base,verified:false,decision:'standard'},admin)).statusCode).toBe(200);
    const row=await one("SELECT cancel_counts_against_driver,emergency_decision FROM trips WHERE status='cancelled'");
    expect(row).toMatchObject({cancel_counts_against_driver:true,emergency_decision:'standard'});
  });
  it('keeps the original order on a problem report after emergency redispatch', async () => {
    const {trip,d,o}=await assigned();
    const admin=await operationsUser();
    const report=await request('/driver/trips/'+trip.id+'/problems','POST',
      {category:'wrong_shop_location'},d.headers);
    expect(report.statusCode,report.body).toBe(200);
    const release=await request('/admin/dispatch/'+trip.id+'/emergency-release','POST',
      {driverId:d.uid,verified:true,decision:'exempt',reason:'Shop address confirmed incorrect'},admin);
    expect(release.statusCode,release.body).toBe(200);
    const queue=await request('/admin/problem-reports','GET',undefined,admin);
    expect(queue.json().reports).toMatchObject([{
      id:report.json().id,tripId:trip.id,driverId:d.uid,orderId:o.orderId,
      tripStatus:'cancelled',status:'open'
    }]);
  });
  it('driver problem reports are validated, private, urgent-first and never release the driver',async()=>{
    const {trip,d}=await assigned();
    const other=await courier(2);
    const admin=await operationsUser();
    const url='/driver/trips/'+trip.id+'/problems';
    expect((await request(url,'POST',{category:'other'},d.headers)).statusCode).toBe(400);
    expect((await request(url,'POST',{category:'made_up'},d.headers)).statusCode).toBe(400);
    expect((await request(url,'POST',{category:'shop_closed',note:'Shutter is down',extra:1},d.headers)).statusCode).toBe(400);
    expect((await request(url,'POST',{category:'shop_closed'},other.headers)).statusCode).toBe(404);
    const slow=await request(url,'POST',{category:'excessive_prep_delay'},d.headers);
    expect(slow.statusCode).toBe(200);
    expect(slow.json()).toMatchObject({status:'open',urgent:false});
    expect((await request(url,'POST',{category:'excessive_prep_delay'},d.headers)).statusCode).toBe(409);
    const crash=await request(url,'POST',{category:'accident_medical',note:'Slipped on the road'},d.headers);
    expect(crash.json()).toMatchObject({status:'open',urgent:true});
    expect((await one("SELECT status FROM trips WHERE id='"+trip.id+"'")).status).toBe('assigned');
    expect((await one("SELECT driver_id FROM trips WHERE id='"+trip.id+"'")).driver_id).toBe(d.uid);
    expect((await request(url,'GET',undefined,d.headers)).json().reports).toHaveLength(2);
    expect((await request(url,'GET',undefined,other.headers)).json().reports).toHaveLength(0);
    expect((await request('/admin/problem-reports','GET',undefined,d.headers)).statusCode).toBe(403);
    const queue=(await request('/admin/problem-reports','GET',undefined,admin)).json().reports;
    expect(queue.map((r:{category:string})=>r.category)).toEqual(['accident_medical','excessive_prep_delay']);
    expect(queue[0]).toMatchObject({urgent:true,driverId:d.uid,tripId:trip.id,tripStatus:'assigned'});
    const close=(rid:string,body:object,h=admin)=>request('/admin/problem-reports/'+rid+'/resolve','POST',body,h);
    expect((await close(crash.json().id,{status:'resolved',note:'ok'})).statusCode).toBe(400);
    expect((await close(crash.json().id,{status:'resolved',note:'Called the driver'},d.headers)).statusCode).toBe(403);
    expect((await close(crash.json().id,{status:'resolved',note:'Called the driver and sent help'})).statusCode).toBe(200);
    expect((await close(crash.json().id,{status:'dismissed',note:'Second decision'})).statusCode).toBe(409);
    expect((await request('/admin/problem-reports','GET',undefined,admin)).json().reports).toHaveLength(1);
    expect((await one("SELECT count(*) FROM audit_logs WHERE action IN ('driver.problem_report','admin.problem_report.resolve')")).count).toBe('3');
    expect((await request(url,'POST',{category:'accident_medical',note:'Another fall'},d.headers)).statusCode).toBe(200);
    await db.pool.query("UPDATE trips SET status='cancelled' WHERE id=$1",[trip.id]);
    expect((await request(url,'POST',{category:'shop_closed'},d.headers)).statusCode).toBe(404);
  });
  it('emergency release cannot strand collected goods',async()=>{
    const {trip,d,o,collect}=await assigned();
    await call(o.id,'ready');
    await collect();
    const result=await request('/admin/dispatch/'+trip.id+'/emergency-release','POST',
      {driverId:d.uid,verified:false,decision:'standard',reason:'After pickup'},await operationsUser());
    expect(result.statusCode).toBe(409);
  });
  it('reoffers an uncollected trip to a different driver and blocks post-pickup release', async () => {
    const { o, d, trip } = await assigned();
    const other = await courier(2);
    const release = await d.post('trips/' + trip.id + '/release');
    expect(release.statusCode, release.body).toBe(200);
    await tick();
    expect((await d.work()).offers).toHaveLength(0);
    const f = (await other.work()).offers[0];
    expect((await other.post('offers/' + f.id + '/accept')).statusCode).toBe(200);
    const next = (await other.work()).active;
    await call(o.id, 'ready');
    await other.post('stops/' + next.stops[0].id + '/pickup');
    expect((await other.post('trips/' + next.id + '/release')).statusCode).toBe(409);
  });
  it('rehearses a single delivery with four separate authenticated accounts', async () => {
    const order = await placedOrder();
    const raw = generateOpaqueToken();
    const seller = { authorization: 'Bearer ' + raw };
    await db.pool.query(
      `INSERT INTO device_sessions(user_id,device_id_hash,refresh_hash,expires_at)
       SELECT seller_user_id,'seller-test',$1,$2 FROM shops`,
      [hmacSha256Hex(PEPPER,raw), new Date(nowMs + 3600000)],
    );
    await db.pool.query(`INSERT INTO shop_members(shop_id,user_id,member_role)
      SELECT id,seller_user_id,'owner' FROM shops`);
    const admin = await reviewer();
    const driver = await courier(1);
    const getOrder = () => request('/admin/orders/' + order.orderId, 'GET', undefined, admin);
    const listed = await request('/seller/orders', 'GET', undefined, seller);
    const shopOrder = listed.json()[0].id;
    expect((await getOrder()).json().shops[0].id).toBe(shopOrder);
    expect((await request('/seller/orders', 'GET')).json()).toEqual([]);
    await tick();
    expect((await driver.work()).offers).toHaveLength(0);
    const path = '/seller/orders/' + shopOrder;
    expect((await request(path + '/accept','POST',{prepMinutes:8},seller)).statusCode).toBe(200);
    await tick();
    const offer = (await driver.work()).offers[0];
    expect((await driver.post('offers/' + offer.id + '/accept')).statusCode).toBe(200);
    const trip = (await driver.work()).active;
    expect((await request(path + '/ready','POST',{},seller)).statusCode).toBe(200);
    expect((await driver.post('stops/' + trip.stops[0].id + '/pickup')).statusCode).toBe(200);
    const codePath = '/orders/' + order.orderId + '/delivery-code';
    expect((await request(codePath,'POST',{},seller)).statusCode).toBe(409);
    const code = (await request(codePath,'POST')).json().code;
    const deliver = () => driver.post('trips/' + trip.id + '/deliver',{code});
    expect((await deliver()).statusCode).toBe(200);
    expect((await deliver()).statusCode).toBe(409);
    expect((await getOrder()).json()).toMatchObject({
      id:order.orderId, payment_status:'paid', status:'completed',
      shops:[{id:shopOrder,status:'delivered'}],
    });
    expect((await one("SELECT count(*) FROM inventory_movements WHERE movement_type='commit'")).count).toBe('1');
    const earnings = await db.pool.query('SELECT driver_id,trip_id FROM driver_earnings');
    expect(earnings.rows).toEqual([{driver_id:driver.uid, trip_id:trip.id}]);
  });

  it('keeps proof customer-only and completes and credits exactly once', async () => {
    const { o, d, trip, collect } = await assigned();
    const issue = (headers = auth()) =>
      app.inject({ method: 'POST', url: '/orders/' + o.orderId + '/delivery-code', headers });
    expect((await issue()).statusCode).toBe(409);
    await call(o.id, 'ready');
    await collect();
    expect((await issue({ authorization: 'Bearer invalid' })).statusCode).toBe(401);
    const r = await issue();
    expect(r.statusCode, r.body).toBe(200);
    const code = r.json().code;
    expect((await issue()).json().code).toBe(code);
    expect(JSON.stringify(await d.work())).not.toContain('"code"');
    const confirm = (input: string) => d.post('trips/' + trip.id + '/deliver', { code: input });
    expect((await confirm('123')).statusCode).toBe(400);
    expect((await confirm(code === '123456' ? '654321' : '123456')).statusCode).toBe(409);
    expect((await one('SELECT attempts FROM delivery_otps')).attempts).toBe(1);
    const result = await Promise.all([confirm(code), confirm(code)]);
    expect(result.map((r) => r.statusCode).sort(), result.map((r) => r.body).join()).toEqual([
      200, 409,
    ]);
    expect((await issue()).statusCode).toBe(409);
    expect((await one('SELECT status FROM orders')).status).toBe('completed');
    expect((await one('SELECT count(*) FROM driver_earnings')).count).toBe('1');
    expect((await d.work()).earnedPaise).toBe(trip.payPaise);
    const overview = await request('/driver/dashboard','GET',undefined,d.headers);
    expect(overview.json()).toMatchObject({
      profile: { completed: 1 },
      totals: { lifetime: trip.payPaise, today: trip.payPaise }
    });
  });
  it('locks five wrong guesses and rejects expired proof until customer renewal', async () => {
    const { o, d, trip, collect } = await assigned();
    await call(o.id, 'ready');
    await collect();
    const issue = () =>
      app.inject({
        method: 'POST',
        url: '/orders/' + o.orderId + '/delivery-code',
        headers: auth(),
      });
    const code = (await issue()).json().code;
    const confirm = (input: string) => d.post('trips/' + trip.id + '/deliver', { code: input });
    for (let i = 0; i < 5; i++) await confirm(code === '000000' ? '111111' : '000000');
    expect((await confirm(code)).statusCode).toBe(409);
    expect((await issue()).statusCode).toBe(409);
    nowMs += 600000;
    expect((await confirm(code)).statusCode).toBe(409);
    expect(await one('SELECT id FROM driver_earnings')).toBeUndefined();
    expect((await confirm((await issue()).json().code)).statusCode).toBe(200);
  });
  async function assigned() {
    const o = await prepare();
    await call(o.id, 'accept');
    const d = await courier(1);
    await tick();
    const f = (await d.work()).offers[0];
    expect((await d.post('offers/' + f.id + '/accept')).statusCode).toBe(200);
    const trip = (await d.work()).active;
    const collect = () => d.post('stops/' + trip.stops[0].id + '/pickup');
    return { o, d, trip, collect };
  }
  it('serializes overlapping release and pickup without orphaning a paid delivery', async()=>{
    const { o,d,trip,collect }=await assigned();
    expect((await call(o.id,'ready')).statusCode).toBe(200);
    const gate=await db.pool.connect();
    const waiting=async (n:number)=>{
      for(let k=0;k<120;k++){
        const r=await one("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%FOR UPDATE OF o%'");
        if(r.n>=n)return;
        await new Promise(r=>setTimeout(r,10));
      }
      throw Error('Requests did not reach the order lock');
    };
    try{
      await gate.query('BEGIN');
      await gate.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE',[o.orderId]);
      const release=d.post('trips/'+trip.id+'/release').then(r=>r.statusCode);
      await waiting(1);
      const pickup=collect().then(r=>r.statusCode);
      await waiting(2);
      await gate.query('COMMIT');
      const responses=await Promise.all([release,pickup]);
      expect(responses).toEqual([200,409]);
      expect((await one('SELECT status FROM deliveries')).status).toBe('offered');
      expect((await one('SELECT status FROM shop_orders')).status).toBe('ready_for_pickup');
      expect((await one("SELECT count(*) FROM inventory_movements WHERE movement_type='commit'")).count).toBe('0');
    } finally {await gate.query('ROLLBACK');gate.release();}
  });
  it('skips expired rounds when the dispatch worker starts late', async()=>{
    await call((await prepare()).id,'accept');
    nowMs+=185000;
    const d=await courier(1);
    await tick();
    expect(Date.parse((await d.work()).offers[0].expiresAt)-nowMs).toBe(55000);
    nowMs+=55000;
    await tick();
    expect((await one('SELECT escalated_at FROM trips')).escalated_at).toBeTruthy();
  });
  it('opens after acceptance and the preparation guard, with fresh offer time',async()=>{
    const o=await prepare();
    await tick();
    expect(await one('SELECT id FROM trips')).toBeUndefined();
    expect((await request('/seller/orders/'+o.id+'/accept','POST',{prepMinutes:15})).statusCode).toBe(200);
    const accepted = (await request('/seller/orders')).json()[0];
    expect(accepted.member_role).toBe('owner');
    expect(accepted.seller_payable_paise).toBeDefined();
    expect(accepted.prep_minutes).toBe(15);
    expect(Date.parse(accepted.accepted_at)).toBe(nowMs);
    expect(Date.parse(accepted.ready_deadline)).toBe(nowMs + 1200000);
    nowMs+=419999;
    await tick();
    expect(await one('SELECT id FROM trips')).toBeUndefined();
    nowMs++;
    const d=await courier(1);
    await tick();
    expect(Date.parse((await d.work()).offers[0].expiresAt)).toBe(nowMs+120000);
  });
  it('frees a waiting driver without a cancellation penalty, then redispatches only when ready',async()=>{
    const {o,d,trip}=await assigned();
    expect((await d.post('stops/'+trip.stops[0].id+'/arrive')).statusCode).toBe(200);
    nowMs+=299999; await tick();
    expect((await d.work()).active.id).toBe(trip.id);
    nowMs++; await d.locate(); await tick();
    expect((await d.work()).active).toBeNull();
    expect((await d.work()).offers).toHaveLength(0);
    expect((await one("SELECT cancel_counts_against_driver FROM trips WHERE status='cancelled'")).cancel_counts_against_driver).toBe(false);
    await call(o.id,'ready');await tick();
    expect((await d.work()).offers).toHaveLength(1);
  });
  it('expires accepted on-demand shops once at 20 minutes after acceptance',async()=>{
    const o=await prepare(); nowMs+=300000;
    await call(o.id,'accept'); nowMs+=1199999; await service.sweep();
    expect((await one('SELECT status FROM shop_orders')).status).toBe('accepted');
    nowMs++; expect((await call(o.id,'ready')).statusCode).toBe(409);
    await Promise.all([service.sweep(),service.sweep()]);
    expect((await one('SELECT count(*) FROM strikes')).count).toBe('1');
    expect((await one('SELECT status FROM orders')).status).toBe('cancelled');
    expect((await one('SELECT amount_paise FROM refunds')).amount_paise).toBe(String(o.amountPaise));
  });
  it('rolls back a broken dispatch and offers the next paid order',async()=>{
    const first=await prepare('staff');
    await call(first.id,'accept');
    nowMs+=1000;
    const other=await placeAndStart();
    await webhook(captured(other,{eventId:'other',gatewayPaymentId:'other'}));
    const shop=(await db.pool.query('SELECT id FROM shop_orders WHERE order_id=$1',[other.orderId])).rows[0];
    await call(shop.id,'accept');
    await db.pool.query(`CREATE FUNCTION test_block_first() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.order_id=(SELECT id FROM orders ORDER BY placed_at LIMIT 1) THEN
        RAISE EXCEPTION 'simulated dispatch failure'; END IF; RETURN NEW; END; $$;
      CREATE TRIGGER test_broken BEFORE INSERT ON deliveries FOR EACH ROW EXECUTE FUNCTION test_block_first()`);
    const d=await courier(1);
    await tick();
    expect((await one('SELECT order_id FROM deliveries')).order_id).toBe(other.orderId);
    expect((await one('SELECT count(*) FROM trips')).count).toBe('1');
    expect((await d.work()).offers).toHaveLength(1);
  });
  it('keeps mixed basket fees and perishables out of the expired retry refund',async()=>{
    second=(await one("INSERT INTO products(shop_id,category_id,name,price_paise) SELECT shop_id,category_id,'Produce',10000 FROM products RETURNING id")).id;
    await db.pool.query('UPDATE inventory SET quantity_available=10');
    const {o,d,trip,collect}=await assigned();
    await db.pool.query('UPDATE order_items SET perishable=true WHERE product_id=$1',[second]);
    await call(o.id,'ready');await collect();
    const id=await absent(d,trip.id);
    const res=await request('/seller/attempts/'+id+'/return','POST');
    expect(res.statusCode,res.body).toBe(200);
    nowMs+=1800000;
    await recoverReturns(db.pool,()=>nowMs);
    expect((await one('SELECT amount_paise FROM refunds')).amount_paise).toBe('60000');
    expect((await db.pool.query('SELECT quantity_available FROM inventory WHERE product_id=$1',[second])).rows[0].quantity_available).toBe(9);
  });
  async function reviewer(){
    const actor=(await one("INSERT INTO users(phone) SELECT '+91800000'||lpad(count(*)::text,4,'0') FROM users RETURNING id")).id;
    return {authorization:'Bearer '+await adminSession(db.pool,PEPPER,actor,nowMs)};
  }
  it('retries a confirmed failure once without duplicating the liability',async()=>{
    const o=await prepare();gateway.refundOutcome='failed';
    await call(o.id,'reject');
    const id=(await one("SELECT id FROM refunds WHERE status='failed'")).id;
    const headers=await reviewer();
    const retry=()=>request('/admin/refunds/'+id+'/retry','POST',{reason:'Provider failure verified'},headers);
    gateway.refundOutcome='completed';
    const results=await Promise.all([retry(),retry()]);
    expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
    await refunds.processRefunds();
    expect((await one("SELECT count(*) FROM refunds WHERE status='completed'")).count).toBe('1');
    expect(gateway.refunds.size).toBe(2);
    expect((await retry()).statusCode).toBe(409);
  });
  async function absent(d:Awaited<ReturnType<typeof courier>>,trip:string){
    const start=nowMs;
    const act=(name:string)=>d.post('trips/'+trip+'/'+name);
    expect((await act('arrive')).statusCode).toBe(200);
    nowMs+=600000;await d.locate();
    expect((await act('unavailable')).statusCode).toBe(200);
    const headers=await reviewer();
    const attempts=await request('/admin/attempts','GET',undefined,headers);
    const id=attempts.json()[0].id;
    const stamp=(ms:number)=>new Date(start+ms).toISOString();
    const close=()=>request('/admin/attempts/'+id+'/close','POST',{
      reason:'Verified contact history',calls:[stamp(1000),stamp(60000)],noticeAt:stamp(2000)},headers);
    const res=await close();expect(res.statusCode,res.body).toBe(200);
    expect((await close()).statusCode).toBe(409);
    expect((await d.work()).active).toBeNull();
    return id;
  }
  it('verifies a customer refusal by GPS arrival, pays the driver once and keeps the reattempt option',async()=>{
    const {o,d,trip,collect}=await assigned();
    await call(o.id,'ready');await collect();
    const act=(name:string)=>d.post('trips/'+trip.id+'/'+name);
    expect((await act('refused')).statusCode).toBe(409);
    expect((await act('arrive')).statusCode).toBe(200);
    expect((await d.locate()).statusCode).toBe(200);
    expect((await act('refused')).statusCode).toBe(200);
    expect((await act('refused')).statusCode).toBe(409);
    const headers=await reviewer();
    const queue=(await request('/admin/attempts','GET',undefined,headers)).json();
    expect(queue[0]).toMatchObject({failure_kind:'refused',pending:0});
    const close=()=>request('/admin/attempts/'+queue[0].id+'/close','POST',{reason:'Customer refusal confirmed by call'},headers);
    const res=await close();expect(res.statusCode,res.body).toBe(200);
    expect((await close()).statusCode).toBe(409);
    expect((await one('SELECT count(*) FROM driver_earnings')).count).toBe('1');
    expect((await one('SELECT retry_until FROM delivery_attempts')).retry_until).not.toBeNull();
  });
  it('still requires logged calls and the waiting period for an unavailable customer',async()=>{
    const {o,d,trip,collect}=await assigned();
    await call(o.id,'ready');await collect();
    const act=(name:string)=>d.post('trips/'+trip.id+'/'+name);
    expect((await act('arrive')).statusCode).toBe(200);
    nowMs+=600000;await d.locate();
    expect((await act('unavailable')).statusCode).toBe(200);
    const headers=await reviewer();
    const id=(await request('/admin/attempts','GET',undefined,headers)).json()[0].id;
    expect((await request('/admin/attempts/'+id+'/close','POST',{reason:'No contact evidence supplied'},headers)).statusCode).toBe(409);
    expect((await one('SELECT count(*) FROM driver_earnings')).count).toBe('0');
  });
  it('escalates unconfirmed returns after 24 hours and lets operations confirm without auto-refunding',async()=>{
    const {o,d,trip,collect}=await assigned();
    await call(o.id,'ready');await collect();
    const id=await absent(d,trip.id);
    nowMs+=24*3600000-1000;await recoverReturns(db.pool,()=>nowMs);
    expect((await one('SELECT count(*) FROM delivery_returns WHERE escalated_at IS NOT NULL')).count).toBe('0');
    const headers=await reviewer();
    const confirm=(body:object,h=headers)=>request('/admin/attempts/'+id+'/confirm-returns','POST',body,h);
    expect((await confirm({reason:'Seller confirmed by phone'})).statusCode).toBe(409);
    nowMs+=2000;await recoverReturns(db.pool,()=>nowMs);
    expect((await one('SELECT count(*) FROM delivery_returns WHERE escalated_at IS NOT NULL')).count).toBe('1');
    expect(await one('SELECT id FROM refunds')).toBeUndefined();
    const queue=(await request('/admin/attempts','GET',undefined,headers)).json();
    expect(queue[0]).toMatchObject({id,pending:1,escalated:1});
    expect((await confirm({reason:'ok'})).statusCode).toBe(400);
    expect((await confirm({reason:'Seller confirmed by phone'},d.headers)).statusCode).toBe(401);
    expect((await confirm({reason:'Seller confirmed by phone'})).statusCode).toBe(200);
    expect((await confirm({reason:'Seller confirmed by phone'})).statusCode).toBe(409);
    expect((await one("SELECT count(*) FROM audit_logs WHERE action='admin.returns.confirm'")).count).toBe('1');
    await recoverReturns(db.pool,()=>nowMs);
    expect((await one('SELECT count(*) FROM refunds')).count).toBe('1');
  });
  it('does not reattempt or refund perishable-only goods',async()=>{
    const {o,d,trip,collect}=await assigned();
    await db.pool.query('UPDATE order_items SET perishable=true');
    await call(o.id,'ready');await collect();
    const id=await absent(d,trip.id);
    expect((await request('/orders/'+o.orderId+'/reattempt','POST')).statusCode).toBe(409);
    expect((await request('/admin/attempts/'+id+'/dispose','POST',{reason:'Verified disposal'},await reviewer())).statusCode).toBe(200);
    await recoverReturns(db.pool,()=>nowMs);
    expect(await one('SELECT id FROM refunds')).toBeUndefined();
    expect((await one('SELECT count(*) FROM driver_earnings')).count).toBe('1');
  });
  it('requires paid retry and return, then refunds items only after second failure',async()=>{
    const {o,d,trip,collect}=await assigned();
    await call(o.id,'ready');await collect();
    const id=await absent(d,trip.id);
    const retry=()=>request('/orders/'+o.orderId+'/reattempt','POST');
    const pay=await retry();expect(pay.statusCode,pay.body).toBe(200);
    const event=captured(pay.json(),{eventId:'evt-retry',gatewayPaymentId:'pay-retry'});
    expect((await webhook(event)).json().result).toBe('confirmed');
    expect((await webhook(event)).json().result).toBe('duplicate');
    await recoverReturns(db.pool,()=>nowMs);
    expect((await one('SELECT status FROM deliveries')).status).toBe('failed');
    const returned=(key:string)=>request('/seller/attempts/'+key+'/return','POST');
    expect((await returned(id)).statusCode).toBe(200);
    await recoverReturns(db.pool,()=>nowMs);await tick();
    const f=(await d.work()).offers[0];
    expect((await d.post('offers/'+f.id+'/accept')).statusCode).toBe(200);
    const secondTrip=(await d.work()).active;
    expect((await d.post('stops/'+secondTrip.stops[0].id+'/pickup')).statusCode).toBe(200);
    const secondId=await absent(d,secondTrip.id);
    expect((await retry()).statusCode).toBe(409);
    await returned(secondId);await recoverReturns(db.pool,()=>nowMs);
    expect((await one('SELECT count(*) FROM driver_earnings')).count).toBe('2');
    expect((await one('SELECT amount_paise FROM refunds')).amount_paise).toBe('60000');
    expect((await one('SELECT quantity_available FROM inventory')).quantity_available).toBe(10);
    await refunds.processRefunds();
    expect((await one('SELECT status FROM refunds')).status).toBe('completed');
    expect((await one('SELECT payment_status FROM orders')).payment_status).toBe('partially_refunded');
  });
  it('permits early assignment but requires seller readiness before pickup', async()=>{
    const o=await prepare();
    await call(o.id,'accept');
    const d=await courier(1);
    await tick();
    const offer=(await d.work()).offers[0];
    expect((await d.post('offers/'+offer.id+'/accept')).statusCode).toBe(200);
    const stop=(await d.work()).active.stops[0];
    expect((await d.post('stops/'+stop.id+'/pickup')).statusCode).toBe(409);
    expect((await call(o.id,'cancel')).statusCode).toBe(200);
    expect((await d.work()).active).toBeNull();
    expect((await one('SELECT status FROM deliveries')).status).toBe('cancelled');
  });
  it('only the assignee can collect a ready order once, committing its reservation', async () => {
    const { o, d, trip, collect } = await assigned();
    expect((await collect()).statusCode).toBe(409);
    await call(o.id, 'ready');
    expect(
      (await (await courier(2)).post('stops/' + trip.stops[0].id + '/pickup')).statusCode,
    ).toBe(409);
    const first = await collect();
    expect(first.statusCode, first.body).toBe(200);
    expect((await collect()).statusCode).toBe(409);
    expect(await one('SELECT quantity_reserved,quantity_available FROM inventory')).toMatchObject({
      quantity_reserved: 0,
      quantity_available: 8,
    });
    expect((await d.work()).active.stops).toHaveLength(1);
    expect((await one('SELECT status FROM deliveries')).status).toBe('on_the_way');
    expect((await call(o.id, 'cancel')).statusCode).toBe(409);
  });
  it('offers the nearest three after acceptance, opens to all at 2 minutes and escalates at 4', async () => {
    const o = await prepare();
    const drivers = await Promise.all(
      [0, 0.001, 0.002, 0.003, 0.03].map((offset, i) => courier(i, offset)),
    );
    await call(o.id,'accept');
    const placed=nowMs;
    nowMs+=2000;
    await Promise.all([tick(), tick()]);
    expect((await one('SELECT count(*) FROM trip_offers')).count).toBe('3');
    const first = (await drivers[0]!.work()).offers[0];
    expect(Date.parse(first.expiresAt)).toBe(placed+120000);
    expect((await drivers[3]!.work()).offers).toHaveLength(0);
    expect((await drivers[1]!.post('offers/' + first.id + '/accept')).statusCode).toBe(409);
    expect((await drivers[0]!.post('offers/' + first.id + '/reject')).statusCode).toBe(200);
    await call(o.id, 'accept');
    nowMs=placed+119999;
    await Promise.all(drivers.map(d=>d.locate()));
    await tick();
    expect((await drivers[3]!.work()).offers).toHaveLength(0);
    nowMs++;
    const old = await one(
      "SELECT id FROM trip_offers WHERE status='offered' AND driver_id='" + drivers[1]!.uid + "'",
    );
    expect((await drivers[1]!.post('offers/' + old.id + '/accept')).statusCode).toBe(409);
    await tick();
    expect((await drivers[3]!.work()).offers).toHaveLength(1);
    expect((await drivers[0]!.work()).offers).toHaveLength(0);
    expect(Date.parse((await drivers[4]!.work()).offers[0].expiresAt)).toBe(placed+240000);
    nowMs=placed+239999;
    await drivers[4]!.locate();
    await tick();
    const finalOffer=(await drivers[4]!.work()).offers[0];
    expect((await one('SELECT escalated_at FROM trips')).escalated_at).toBeNull();
    nowMs++;
    expect((await drivers[4]!.post('offers/'+finalOffer.id+'/accept')).statusCode).toBe(409);
    await tick();
    expect((await one('SELECT offer_round FROM trips')).offer_round).toBe(2);
    expect((await one('SELECT escalated_at FROM trips')).escalated_at).toBeTruthy();
    expect((await one("SELECT count(*) FROM trip_offers WHERE status='rejected'")).count).toBe('1');
    const id = (await one('SELECT id FROM trips')).id;
    const retry = () =>
      app.inject({ method: 'POST', url: '/admin/dispatch/' + id + '/retry', headers: auth() });
    expect((await retry()).statusCode).not.toBe(200);
    token = await adminSession(
      db.pool,
      PEPPER,
      (await one('SELECT customer_id FROM orders')).customer_id,
      nowMs,
    );
    expect((await retry()).statusCode).toBe(200);
    expect((await retry()).statusCode).toBe(409);
    await tick();
    expect((await drivers[4]!.work()).offers).toHaveLength(0);
  });
  it('allows one audited admin assignment only after escalation and rechecks eligibility', async () => {
    await call((await prepare()).id,'accept');
    const d = await courier(1);
    await tick();
    const id = (await one('SELECT id FROM trips')).id;
    const url = '/admin/dispatch/' + id;
    const actor = (await one('SELECT customer_id FROM orders')).customer_id;
    const admin = () => ({ authorization: 'Bearer ' + raw });
    const raw = await adminSession(db.pool, PEPPER, actor, nowMs);
    const assign = () => request(url + '/assign', 'POST', {driverId:d.uid}, admin());
    expect((await assign()).statusCode).toBe(409);
    nowMs += 240000;
    await tick();
    expect((await request(url+'/drivers','GET',undefined,d.headers)).statusCode).toBe(403);
    expect((await assign()).statusCode).toBe(409);
    await d.locate();
    expect((await request(url+'/drivers','GET',undefined,admin())).json()[0].id).toBe(d.uid);
    const results = await Promise.all([assign(),assign()]);
    expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
    expect((await d.work()).active.id).toBe(id);
    expect((await one("SELECT count(*) FROM audit_logs WHERE action='admin.dispatch.assign'")).count).toBe('1');
  });
  it('one winner for competing acceptances and cancellation releases that driver', async () => {
    const o = await prepare();
    await call(o.id, 'accept');
    const drivers = [await courier(1), await courier(2)];
    await tick();
    const results = await Promise.all(
      drivers.map(async (d) => d.post('offers/' + (await d.work()).offers[0].id + '/accept')),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await one("SELECT id FROM trip_offers WHERE status='lost_race'")).toBeTruthy();
    expect((await call(o.id, 'cancel')).statusCode).toBe(200);
    expect((await one('SELECT status FROM trips')).status).toBe('cancelled');
  });
  it('checks availability again on acceptance', async () => {
    const o = await prepare();
    await call(o.id, 'accept');
    const d = await courier(1);
    await tick();
    const f = (await d.work()).offers[0];
    await db.pool.query('DELETE FROM driver_locations_current');
    expect((await d.post('offers/' + f.id + '/accept')).statusCode).toBe(409);
  });
  it('allows staff to accept and mark ready but prevents rejection, cancellation and backwards transitions', async () => {
    const o = await prepare('staff');
    const profile = await request('/seller/shop');
    expect(profile.statusCode, profile.body).toBe(200);
    expect(profile.json()).toEqual({
      shopId: o.shopId, name: 'Shop', addressText: 'Test', status: 'approved', isOpen: true, memberRole: 'staff',
    });
    expect((await app.inject({
      method: 'PATCH', url: '/seller/shop', headers: auth(), payload: { isOpen: false },
    })).statusCode).toBe(404);
    expect((await one('SELECT is_open FROM shops')).is_open).toBe(true);
    const pending = (await request('/seller/orders')).json()[0];
    expect(pending.member_role).toBe('staff');
    expect(pending).not.toHaveProperty('seller_payable_paise');
    expect(pending.ready_deadline).toBeNull();
    expect(
      (await app.inject({ method: 'GET', url: '/seller/orders', headers: auth() })).json(),
    ).toHaveLength(1);
    for (const [action, status] of [
      ['reject', 403],
      ['ready', 409],
      ['accept', 200],
      ['accept', 200],
      ['cancel', 403],
      ['ready', 200],
      ['accept', 409],
    ] as const)
      expect((await call(o.id, action)).statusCode).toBe(status);
    expect((await one('select status from shop_orders')).status).toBe('ready_for_pickup');
  });
  it('rejects access after membership removal', async () => {
    const o = await prepare();
    await db.pool.query('UPDATE shop_members SET is_active=false');
    expect((await request('/seller/shop')).statusCode).toBe(404);
    expect((await request('/seller/orders')).json()).toEqual([]);
    expect((await call(o.id, 'accept')).statusCode).toBe(403);
  });
  it('refunds all fees exactly once on competing seller cancellations', async () => {
    const o = await prepare();
    await call(o.id, 'accept');
    const results = await Promise.all([call(o.id, 'cancel'), call(o.id, 'cancel')]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect(await one('select status,amount_paise from refunds')).toEqual({
      status: 'completed',
      amount_paise: String(o.amountPaise),
    });
    expect((await one('select quantity_available from inventory')).quantity_available).toBe(10);
    expect((await one('select count(*) from strikes')).count).toBe('1');
  });
  it('refunds only the rejected shop, then cancels the balance without a second stock release', async () => {
    const s =
      await one(`INSERT INTO shops(seller_user_id,name,address_text,lat,lng,is_open,onboarding_status)
 SELECT seller_user_id,'Second','Test',lat,lng,true,'approved' FROM shops RETURNING id`);
    second = (
      await db.pool.query(
        `INSERT INTO products(shop_id,category_id,name,price_paise)
 SELECT $1,category_id,'More',10000 FROM products RETURNING id`,
        [s.id],
      )
    ).rows[0].id;
    await db.pool.query('UPDATE inventory SET quantity_available=10');
    const o = await prepare();
    await db.pool.query("INSERT INTO shop_members(shop_id,user_id,member_role) SELECT $1,id,'staff' FROM users WHERE phone='+919876511111'",[s.id]);
    const remaining=(await db.pool.query('SELECT id FROM shop_orders WHERE shop_id=$1',[s.id])).rows[0].id;
    expect((await call(remaining,'accept')).statusCode).toBe(200);
    nowMs+=300000;
    await tick();
    expect(await one('SELECT id FROM trips')).toBeUndefined();
    expect((await call(o.id, 'reject')).statusCode).toBe(200);
    const driver=await courier(1);
    await tick();
    expect(Date.parse((await driver.work()).offers[0].expiresAt)).toBe(nowMs+120000);
    expect((await one('SELECT amount_paise FROM refunds')).amount_paise).toBe('60000');
    expect((await one('SELECT status FROM payments')).status).toBe('captured');
    expect((await one('SELECT payment_status FROM orders')).payment_status).toBe(
      'partially_refunded',
    );
    expect((await one('SELECT sum(quantity_reserved) n FROM inventory')).n).toBe('1');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/orders/' + o.orderId + '/cancel',
          headers: auth(),
        })
      ).statusCode,
    ).toBe(200);
    expect((await one("SELECT sum(amount_paise) n FROM refunds WHERE status='completed'")).n).toBe(
      String(o.amountPaise),
    );
    expect((await one('SELECT status FROM payments')).status).toBe('refunded');
    expect((await one('SELECT sum(quantity_available) n FROM inventory')).n).toBe('20');
  });
  it('times out once at ten minutes and creates a pending fine on the third strike', async () => {
    const o = await prepare();
    await db.pool.query(
      "INSERT INTO strikes(subject_type,subject_id,reason,created_at) SELECT 'shop',$1,'earlier',$2 FROM generate_series(1,2)",
      [o.shopId, new Date(nowMs - 1000)],
    );
    nowMs += 599999;
    await service.sweep();
    expect((await one('SELECT count(*) FROM refunds')).count).toBe('0');
    nowMs++;
    await Promise.all([service.sweep(), service.sweep()]);
    expect(await one('SELECT status,amount_paise FROM shop_fines')).toEqual({
      status: 'pending',
      amount_paise: 4000,
    });
    expect((await one('SELECT count(*) FROM strikes')).count).toBe('3');
  });
  it('pauses at five, denies self reopening and permits an admin to reopen', async () => {
    const o = await prepare();
    await db.pool.query(
      "INSERT INTO strikes(subject_type,subject_id,reason,created_at) SELECT 'shop',$1,'earlier',$2 FROM generate_series(1,4)",
      [o.shopId, new Date(nowMs - 1000)],
    );
    await call(o.id, 'reject');
    await app.inject({
      method: 'PATCH',
      url: '/seller/shop',
      headers: auth(),
      payload: { isOpen: true },
    });
    expect((await one('select is_open from shops')).is_open).toBe(false);
    const reopen = () =>
      app.inject({ method: 'POST', url: '/admin/shops/' + o.shopId + '/reopen', headers: auth() });
    expect((await reopen()).statusCode).toBe(403);
    token = await adminSession(
      db.pool,
      PEPPER,
      (await one('SELECT customer_id FROM orders')).customer_id,
      nowMs,
    );
    expect((await reopen()).statusCode).toBe(200);
    expect((await one('select is_open from shops')).is_open).toBe(true);
  });
  async function windowOrder() {
    const o = await prepare();
    nowMs = Date.parse('2027-01-01T02:30:00Z');
    await db.pool.query("UPDATE orders SET mode='window',slot_start=$1,slot_end=$2", [
      new Date(nowMs),
      new Date(nowMs + 7200000),
    ]);
    return o;
  }
  it('moves an unanswered window once and refunds on the next miss', async () => {
    await windowOrder();
    await service.sweep();
    expect((await one('select window_moved from orders')).window_moved).toBe(true);
    nowMs += 7200000;
    await service.sweep();
    expect((await one('select payment_status from orders')).payment_status).toBe('refunded');
  });
  it('gives an accepted window ten minutes to be ready', async () => {
    await windowOrder();
    await db.pool.query("UPDATE shop_orders SET status='accepted'");
    nowMs += 599999;
    await service.sweep();
    expect((await one('select status from orders')).status).toBe('placed');
    nowMs++;
    await service.sweep();
    expect((await one('select payment_status from orders')).payment_status).toBe('refunded');
  });

  it('keeps refunds independent of an investigated emergency and waives a pending case', async () => {
    const o = await prepare();
    await db.pool.query(
      "INSERT INTO strikes(subject_type,subject_id,reason,created_at) SELECT 'shop',$1,'earlier',$2 FROM generate_series(1,2)",
      [o.shopId, new Date(nowMs - 1000)],
    );
    await call(o.id, 'reject');
    const post = (url: string) =>
      app.inject({
        method: 'POST',
        url,
        headers: auth(),
        payload: { reason: 'Verified emergency' },
      });
    expect((await post('/seller/orders/' + o.id + '/explain')).statusCode).toBe(200);
    const url = '/admin/shop-orders/' + o.id + '/exempt';
    expect((await post(url)).statusCode).toBe(403);
    token = await adminSession(
      db.pool,
      PEPPER,
      (await one('SELECT customer_id FROM orders')).customer_id,
      nowMs,
    );
    expect((await post(url)).statusCode).toBe(200);
    expect((await one('select status from shop_fines')).status).toBe('waived');
    expect((await one('select strikes_count from shops')).strikes_count).toBe(2);
    expect((await one('select payment_status from orders')).payment_status).toBe('refunded');
  });
  it('excludes an admin-confirmed outage before a timeout', async () => {
    const o = await prepare();
    token = await adminSession(
      db.pool,
      PEPPER,
      (await one('SELECT customer_id FROM orders')).customer_id,
      nowMs,
    );
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/admin/shop-orders/' + o.id + '/exempt',
          headers: auth(),
          payload: { reason: 'Platform outage' },
        })
      ).statusCode,
    ).toBe(200);
    nowMs += 600000;
    await service.sweep();
    expect((await one('select count(*) from strikes')).count).toBe('0');
    expect((await one('select payment_status from orders')).payment_status).toBe('refunded');
  });
  const rootLogin = async () => {
    token = await adminSession(
      db.pool,
      PEPPER,
      (await one('SELECT customer_id FROM orders')).customer_id,
      nowMs,
    );
  };
  const readAdmin = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
  const postAdmin = (url: string, payload: object) =>
    app.inject({ method: 'POST', url, headers: auth(), payload });
  it('lists orders, driver reviews and issues without private paths or addresses', async () => {
    const o = await prepare();
    await db.pool.query(
      "INSERT INTO driver_profiles(user_id,vehicle_type,bag_capacity_units) SELECT customer_id,'cycle',1 FROM orders",
    );
    await db.pool.query(
      "INSERT INTO driver_documents(driver_id,doc_type,storage_path) SELECT user_id,'photo','private/driver' FROM driver_profiles",
    );
    await db.pool.query(
      "INSERT INTO issue_reports(order_id,reporter_id,reason,photo_path) SELECT id,customer_id,'Damaged','private/photo' FROM orders",
    );
    expect((await readAdmin('/admin/issues')).statusCode).toBe(403);
    await rootLogin();
    expect((await readAdmin('/admin/orders?limit=0')).statusCode).toBe(400);
    const orders = (await readAdmin('/admin/orders?status=placed')).json().orders;
    expect(orders).toHaveLength(1);
    const detail = await readAdmin('/admin/orders/' + orders[0].id);
    expect(detail.json().shops[0].id).toBe(o.id);
    expect(detail.body).not.toContain('delivery_address');
    const drivers = await readAdmin('/admin/drivers');
    expect(drivers.json().drivers).toHaveLength(1);
    expect(drivers.body).not.toContain('private/');
    const issues = await readAdmin('/admin/issues');
    expect(issues.json().issues[0].has_photo).toBe(true);
    expect(issues.body).not.toContain('private/');
    await db.pool.query('UPDATE admin_accounts SET is_super=false');
    await db.pool.query(
      "INSERT INTO admin_permissions(user_id,admin_role) SELECT customer_id,'support' FROM orders",
    );
    expect((await readAdmin('/admin/issues')).statusCode).toBe(200);
    expect((await readAdmin('/admin/drivers')).statusCode).toBe(403);
    expect(
      (
        await postAdmin('/admin/issues/' + issues.json().issues[0].id + '/decision', {
          status: 'rejected',
          reason: 'Test reason',
        })
      ).statusCode,
    ).toBe(403);
  });
  it('records exactly one dispute outcome without automatically issuing a refund', async () => {
    await prepare();
    await rootLogin();
    const row = await one(
      "INSERT INTO issue_reports(order_id,reporter_id,reason) SELECT id,customer_id,'Damaged' FROM orders RETURNING id",
    );
    const url = '/admin/issues/' + row.id + '/decision';
    const body = { status: 'approved', reason: 'Reviewed evidence', bearer: 'platform' };
    expect((await postAdmin(url, { ...body, refund_paise: 500 })).statusCode).toBe(400);
    const results = await Promise.all([postAdmin(url, body), postAdmin(url, body)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(
      (await one("SELECT count(*) FROM audit_logs WHERE action='admin.issue_decision'")).count,
    ).toBe('1');
    expect((await one('SELECT count(*) FROM refunds')).count).toBe('0');
  });
  it('protects the full explanation period and prevents contradictory fine decisions', async () => {
    const o = await prepare();
    await db.pool.query(
      "INSERT INTO strikes(subject_type,subject_id,reason,created_at) SELECT 'shop',$1,'earlier',$2 FROM generate_series(1,2)",
      [o.shopId, new Date(nowMs - 1000)],
    );
    await call(o.id, 'reject');
    await rootLogin();
    const fine = (await readAdmin('/admin/fines')).json().fines[0];
    const url = '/admin/fines/' + fine.id + '/decision';
    const body = { status: 'approved', reason: 'Investigation complete' };
    expect((await postAdmin(url, body)).statusCode).toBe(409);
    await db.pool.query('UPDATE shop_fines SET explain_until=$1', [new Date(nowMs)]);
    expect((await postAdmin(url, body)).statusCode).toBe(200);
    expect((await postAdmin(url, { ...body, status: 'waived' })).statusCode).toBe(409);
    expect(
      (await postAdmin('/admin/shop-orders/' + o.id + '/exempt', { reason: 'Incident reviewed' }))
        .statusCode,
    ).toBe(409);
    expect((await one('SELECT failure_exemption FROM shop_orders')).failure_exemption).toBeNull();
    expect((await one('SELECT status FROM shop_fines')).status).toBe('approved');
  });
  it('reports captures by India date and counts subsequent refunds once', async () => {
    const o = await prepare();
    await call(o.id, 'reject');
    await rootLogin();
    const amount = (await one('SELECT amount_paise FROM payments')).amount_paise;
    await db.pool.query("UPDATE payments SET captured_at='2026-12-15T18:30:00Z'");
    expect(
      (await readAdmin('/admin/reports/daily?date=2026-12-15')).json().grossCapturedPaise,
    ).toBe('0');
    expect((await readAdmin('/admin/reports/daily?date=2026-12-16')).json()).toMatchObject({
      grossCapturedPaise: amount,
      refundedToDatePaise: amount,
      netCollectedPaise: '0',
      captureCount: 1,
    });
    expect((await readAdmin('/admin/reports/daily?date=2026-02-30')).statusCode).toBe(400);
    expect((await readAdmin('/admin/refunds?status=completed')).json().refunds).toHaveLength(1);
    await db.pool.query('UPDATE payments SET captured_at=$1', [new Date(nowMs)]);
    expect((await readAdmin('/admin/dashboard')).json().finance.grossCapturedTodayPaise).toBe(
      amount,
    );
  });
  it('limits payout details to Finance and Super Admin and preserves exact paise', async () => {
    await prepare();
    await rootLogin();
    const row =
      await one(`INSERT INTO payouts(kind,owner_user_id,cutoff_at,gross_paise,net_paise,status,utr_ref)
      SELECT 'seller',customer_id,now(),9007199254740993,9007199254740993,'ready','private-transfer' FROM orders RETURNING id`);
    await db.pool.query(
      "INSERT INTO payout_lines(payout_id,ref_type,ref_id,amount_paise) SELECT $1,'shop_order',id,9007199254740993 FROM shop_orders",
      [row.id],
    );
    await db.pool.query('UPDATE admin_accounts SET is_super=false');
    await db.pool.query(
      "INSERT INTO admin_permissions(user_id,admin_role) SELECT customer_id,'finance' FROM orders",
    );
    expect((await readAdmin('/admin/payouts?kind=driver')).json().payouts).toHaveLength(0);
    expect((await readAdmin('/admin/payouts?status=ready')).json().payouts).toHaveLength(1);
    const detail = await readAdmin('/admin/payouts/' + row.id);
    expect(detail.json().lines[0].amountPaise).toBe('9007199254740993');
    expect(detail.body).not.toContain('private-transfer');
    expect((await readAdmin('/admin/audit')).statusCode).toBe(403);
    await db.pool.query("UPDATE admin_permissions SET admin_role='operations'");
    for (const path of [
      '/admin/payouts',
      '/admin/payouts/' + row.id,
      '/admin/refunds',
      '/admin/reports/daily?date=2026-12-15',
    ]) {
      expect((await readAdmin(path)).statusCode).toBe(403);
    }
  });
  it('audits category and vehicle limits and rejects stale rule changes', async () => {
    await prepare();
    await rootLogin();
    const url = '/admin/delivery-rules';
    const rules = (await readAdmin(url)).json();
    const category = rules.categories.find((c: {name: string}) => c.name.startsWith('Books'));
    const edit = (path: string, expected: unknown, value: unknown) => app.inject({
      method: 'PATCH', url: url + path, headers: auth(),
      payload: {expected, value, reason:'Pilot load check'},
    });
    const old = {deliveryClass:'standard', defaultWeightG:500};
    const next = {deliveryClass:'special', defaultWeightG:null};
    const path = '/categories/' + category.id;
    expect((await edit(path,old,next)).statusCode).toBe(200);
    expect((await edit(path,old,next)).statusCode).toBe(409);
    expect((await edit('/vehicles/bike',15000,12000)).statusCode).toBe(200);
    expect((await one("SELECT count(*) FROM audit_logs WHERE action LIKE 'admin.%_changed' AND entity_type IN ('category','vehicle')")).count).toBe('2');
    nowMs += 300000;
    expect((await edit('/vehicles/bike',12000,15000)).statusCode).toBe(403);
  });

  it('holds old orders until a missing weight is supplied and rechecks capacity at acceptance', async () => {
    const o = await prepare();
    await db.pool.query('UPDATE orders SET load_snapshot=NULL');
    await db.pool.query("UPDATE categories SET delivery_class='weight_based',default_weight_g=NULL WHERE slug='pharmacy'");
    await call(o.id,'accept');
    await call(o.id,'ready');
    const d = await courier(1);
    await tick();
    expect((await d.work()).offers).toHaveLength(0);
    await db.pool.query('UPDATE products SET packed_weight_g=7500');
    await tick();
    const f = (await d.work()).offers[0];
    expect(f.bags).toBe(1);
    await db.pool.query("UPDATE vehicle_config SET max_load_g=14999 WHERE vehicle_type='bike'");
    expect((await d.post('offers/'+f.id+'/accept')).statusCode).toBe(409);
    expect((await one('SELECT load_snapshot FROM orders')).load_snapshot.totalGrams).toBe(15000);
  });

  it('requires fresh verification, safe bounds and a matching prior setting', async () => {
    await prepare();
    await rootLogin();
    const patch = (key: string, value: number) =>
      app.inject({
        method: 'PATCH',
        url: '/admin/settings/' + key,
        headers: auth(),
        payload: { value, expected: 2, reason: 'Pilot scheduling' },
      });
    const key = 'orders.slot_max_days_ahead';
    expect((await readAdmin('/admin/settings')).json().editable).toContain(key);
    expect((await patch('admin.idle_minutes', 1)).statusCode).toBe(400);
    expect((await patch(key, 8)).statusCode).toBe(400);
    const results = await Promise.all([patch(key, 3), patch(key, 4)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const audit = await readAdmin('/admin/audit');
    expect(
      audit.json().events.filter((e: { action: string }) => e.action === 'admin.setting_changed'),
    ).toHaveLength(1);
    expect(audit.body).not.toContain('Pilot scheduling');
    nowMs += 300000;
    expect((await patch(key, 5)).statusCode).toBe(403);
  });
});
