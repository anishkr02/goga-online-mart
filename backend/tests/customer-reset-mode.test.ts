import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashCredential, verifyCredential } from '../src/services/credentials.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';
import { adminSession } from './helpers/admin.js';

const PEPPER = 'fixture-auth-pepper-0123456789';
const OLD = 'Old synthetic phrase 7!', NEW = 'New synthetic phrase 8!';

describe('PIN-mode customer recovery', () => {
  let db: ScratchDatabase, app: FastifyInstance, now: number, ip: number;
  let first: { id: string; token: string };
  beforeEach(async () => {
    db = await createScratchDatabase(true); now = Date.parse('2026-12-26T10:00:00Z'); ip = 1;
    app = db.registerApp(await buildApp({ pool: db.pool, customerPinOnly: true, authTokenPepper: PEPPER, otpPepper: 'fixture-otp-pepper-0123456789',
      corsOrigin: 'http://localhost:3000', logLevel: 'silent', nowFn: () => now }));
    const admin = async (phone: string) => {
      const id = await user(phone);
      return { id, token: await adminSession(db.pool, PEPPER, id, now) };
    };
    first = await admin('+919800000001');
  });
  afterEach(async () => { await db?.cleanup(); });

  const one = async (sql: string, values: unknown[] = []) => (await db.pool.query(sql, values)).rows[0];
  const user = async (phone: string) => (await one('INSERT INTO users(phone,phone_verified_at) VALUES($1,now()) RETURNING id', [phone])).id as string;
  const post = (url: string, payload: object = {}, token?: string) =>
    app.inject({ method: 'POST', url, payload, remoteAddress: `10.48.0.${ip++ & 255}`,
      headers: token ? { authorization: 'Bearer ' + token } : {} });

  const phone = '+919833333333';
  it('closes public password signup in PIN mode', async () => {
    expect((await post('/auth/customer/register')).statusCode).toBe(404);
  });

  it.each(['ordinary', 'seller', 'driver', 'pin'])('rotates only the intended credential for %s', async kind => {
    const operator = kind === 'seller' || kind === 'driver';
    const deviceId = 'test-device';
    let id: string;
    if (kind === 'pin') {
      const res = await post('/auth/customer/pin/register', { phone, confirmPhone:phone, fullName:'Fixture', pin:'4286', deviceId });
      expect(res.statusCode).toBe(201);
      id = (await one('UPDATE users SET phone_verified_at=now() WHERE phone=$1 RETURNING id', [phone])).id;
    } else {
      id = await user(phone);
      await db.pool.query('INSERT INTO customer_auth_accounts(user_id,password_hash) VALUES($1,$2)', [id, await hashCredential(OLD)]);
      if (operator) await db.pool.query("INSERT INTO operator_role_grants(user_id,role,status) VALUES($1,$2,'active')", [id,kind]);
      expect((await post('/auth/customer/login', {phone,password:OLD,deviceId})).statusCode).toBe(200);
    }
    const code = (await post('/auth/recovery/request', {phone,scope:'customer'})).json().code;
    const path = '/admin/recovery/cases/' + (await one('SELECT id FROM account_recovery_cases WHERE user_id=$1',[id])).id;
    expect((await post(path+'/verify', {senderPhone:phone,code}, first.token)).statusCode).toBe(200);
    const resetToken = (await post(path+'/authorize', {}, first.token)).json().resetToken;
    const reset = (newPassword:string) => post('/auth/recovery/reset',{resetToken,newPassword});
    expect((await reset(operator ? '5793' : NEW)).statusCode).toBe(400);
    const done = await reset(operator ? NEW : '5793');
    expect(done.statusCode,done.body).toBe(200);
    const row = await one('SELECT password_hash,pin_hash FROM customer_auth_accounts WHERE user_id=$1',[id]);
    expect(operator ? row.pin_hash : row.password_hash).toBeNull();
    if (operator) expect(await verifyCredential(row.password_hash,NEW)).toBe(true);
    else expect((await post('/auth/customer/pin/login',{phone,pin:'5793',deviceId})).statusCode).toBe(200);
    expect((await post('/auth/customer/login',{phone,password:OLD,deviceId})).statusCode).toBe(401);
    expect((await post('/auth/customer/pin/login',{phone,pin:'4286',deviceId})).statusCode).toBe(401);
  });
});
