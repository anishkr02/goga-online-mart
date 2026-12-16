import { adminSession } from './helpers/admin.js';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const PEPPER = 'test-auth-pepper-0123456789abcdef';
const APPLICATION = { name: 'Ram Store', addressText: 'Main market road', lat: 27.5, lng: 94.5 };

describe('shop application and approval (real Postgres)', () => {
  let db: ScratchDatabase;
  let app: FastifyInstance;
  let seq = 0;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
    app = db.registerApp(
      await buildApp({
        pool: db.pool,
        corsOrigin: 'http://localhost:3000',
        otpPepper: 'test-otp-pepper-0123456789abcdef',
        authTokenPepper: PEPPER,
        logLevel: 'silent',
      }),
    );
  });

  afterEach(async () => {
    await db.cleanup();
  });

  async function user(isAdmin = false) {
    const phone = `+9198765${String(20000 + seq++)}`;
    const res = await db.pool.query<{ id: string }>(
      'INSERT INTO users (phone, is_admin) VALUES ($1, $2) RETURNING id',
      [phone, isAdmin],
    );
    const token = generateOpaqueToken();
    await db.pool.query(
      `INSERT INTO device_sessions (user_id, device_id_hash, refresh_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 day')`,
      [res.rows[0]!.id, phone, hmacSha256Hex(PEPPER, token)],
    );
    return { id: res.rows[0]!.id, phone, token: isAdmin ? await adminSession(db.pool, PEPPER, res.rows[0]!.id) : token };
  }

  function call(method: 'GET' | 'POST' | 'PATCH', url: string, token: string, payload?: object) {
    return app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });
  }

  async function applied() {
    const seller = await user();
    const res = await call('POST', '/seller/apply', seller.token, APPLICATION);
    expect(res.statusCode).toBe(201);
    return { seller, shopId: res.json<{ shopId: string }>().shopId };
  }

  it('creates one waiting shop with an owner, even on a double tap', async () => {
    const seller = await user();
    const results = await Promise.all([
      call('POST', '/seller/apply', seller.token, APPLICATION),
      call('POST', '/seller/apply', seller.token, APPLICATION),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const rows = await db.pool.query(
      `SELECT s.onboarding_status, s.is_open, m.member_role
       FROM shops s JOIN shop_members m ON m.shop_id = s.id`,
    );
    expect(rows.rows).toEqual([
      { onboarding_status: 'pending_verification', is_open: false, member_role: 'owner' },
    ]);
  });

  it('lets a shop open only after an admin approves it', async () => {
    const admin = await user(true);
    const { seller, shopId } = await applied();
    expect((await call('PATCH', '/seller/shop', seller.token, { isOpen: true })).statusCode).toBe(
      409,
    );

    const list = await call('GET', '/admin/shops', admin.token);
    expect(list.json().shops).toMatchObject([{ shopId, ownerPhone: seller.phone }]);
    const approve = () => call('POST', `/admin/shops/${shopId}/approve`, admin.token);
    expect((await approve()).json()).toMatchObject({ status: 'approved' });
    expect((await approve()).statusCode).toBe(200);

    const open = await call('PATCH', '/seller/shop', seller.token, {
      isOpen: true,
      openingTime: '09:00',
    });
    expect(open.json()).toMatchObject({ isOpen: true, openingTime: '09:00:00' });
    const audit = await db.pool.query('SELECT actor_id, action FROM audit_logs');
    expect(audit.rows).toEqual([{ actor_id: admin.id, action: 'shop_approved' }]);
  });

  it('shows the reason on rejection and lets the seller apply again', async () => {
    const admin = await user(true);
    const { seller, shopId } = await applied();
    const reject = await call('POST', `/admin/shops/${shopId}/reject`, admin.token, {
      reason: 'Address not found',
    });
    expect(reject.statusCode).toBe(200);
    expect((await call('GET', '/seller/shop', seller.token)).json()).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Address not found',
    });
    expect((await call('POST', `/admin/shops/${shopId}/approve`, admin.token)).statusCode).toBe(409);
    const again = await call('POST', '/seller/apply', seller.token, APPLICATION);
    expect(again.json()).toMatchObject({
      shopId,
      status: 'pending_verification',
      rejectionReason: null,
    });
  });

  it('keeps admin actions and other shops away from sellers', async () => {
    const { seller, shopId } = await applied();
    expect((await call('GET', '/admin/shops', seller.token)).statusCode).toBe(403);
    expect((await call('POST', `/admin/shops/${shopId}/approve`, seller.token)).statusCode).toBe(
      403,
    );
    const sneaky = await call('PATCH', '/seller/shop', seller.token, { status: 'approved' });
    expect(sneaky.statusCode).toBe(400);
    const other = await user();
    expect((await call('GET', '/seller/shop', other.token)).statusCode).toBe(404);
    expect((await call('PATCH', '/seller/shop', other.token, { isOpen: false })).statusCode).toBe(
      404,
    );
  });
  it('keeps the Super Admin exception and blocks affiliated Operations decisions', async () => {
    const { seller, shopId } = await applied();
    const token = await adminSession(db.pool, PEPPER, seller.id);
    await db.pool.query("INSERT INTO admin_permissions(user_id,admin_role) VALUES ($1,'operations')",[seller.id]);
    const setSuper = (value: boolean) => db.pool.query('UPDATE admin_accounts SET is_super=$1',[value]);
    const decide = (action: string) => call('POST','/admin/shops/'+shopId+'/'+action,token,{reason:'Review test'});
    await setSuper(false);
    expect((await decide('approve')).statusCode).toBe(403);
    expect((await decide('reject')).statusCode).toBe(403);
    await setSuper(true);
    expect((await decide('approve')).statusCode).toBe(200);
    await db.pool.query('UPDATE shops SET failure_paused_at=now()');
    await setSuper(false);
    expect((await decide('reopen')).statusCode).toBe(403);
    await setSuper(true);
    expect((await decide('reopen')).statusCode).toBe(200);
  });

  it('limits dashboard sections to authorized roles and counts pending applications', async () => {
    const { seller } = await applied();
    const admin = await user(true);
    const view = (token: string) => call('GET','/admin/dashboard',token);
    expect((await view(seller.token)).statusCode).toBe(403);
    expect((await view(admin.token)).json()).toMatchObject({operations:{shopsPending:1},finance:{grossCapturedTodayPaise:'0'}});
    await db.pool.query('UPDATE admin_accounts SET is_super=false');
    await db.pool.query("INSERT INTO admin_permissions(user_id,admin_role) VALUES ($1,'support')",[admin.id]);
    const support = (await view(admin.token)).json();
    expect(support.openIssues).toBe(0);
    expect(support).not.toHaveProperty('finance');
    expect(support).not.toHaveProperty('operations');
    await db.pool.query("UPDATE admin_permissions SET admin_role='finance'");
    const finance = (await view(admin.token)).json();
    expect(finance.finance.readyPayouts).toBe(0);
    expect(finance).not.toHaveProperty('customers');
    expect(finance).not.toHaveProperty('operations');
  });
});
