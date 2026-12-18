import { adminSession } from './helpers/admin.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { createRequireRole } from '../src/middleware/auth.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const AUTH_PEPPER = 'test-auth-pepper-0123456789abcdef';

async function createUserSession(
  db: ScratchDatabase,
  opts: {
    phone: string;
    isAdmin?: boolean;
    makeSeller?: boolean;
    makeDriver?: boolean;
  },
): Promise<{ userId: string; token: string }> {
  const userRes = await db.pool.query<{ id: string }>(
    `INSERT INTO "users" ("phone", "is_admin", "phone_verified_at")
     VALUES ($1, $2, now())
     RETURNING "id"`,
    [opts.phone, opts.isAdmin ?? false],
  );
  const userId = userRes.rows[0]!.id;

  if (opts.makeSeller) {
    await db.pool.query(
      `INSERT INTO "shops" ("seller_user_id", "name", "address_text", "lat", "lng")
       VALUES ($1, 'Test Shop', 'Gogamukh', 27.5, 94.4)`,
      [userId],
    );
  }
  if (opts.makeDriver) {
    await db.pool.query(
      `INSERT INTO "driver_profiles" ("user_id", "vehicle_type", "bag_capacity_units")
       VALUES ($1, 'bike', 3)`,
      [userId],
    );
  }

  const token = generateOpaqueToken();
  const tokenHash = hmacSha256Hex(AUTH_PEPPER, token);
  const deviceHash = hmacSha256Hex(AUTH_PEPPER, `dev-${opts.phone}`);
  await db.pool.query(
    `INSERT INTO "device_sessions" ("user_id", "device_id_hash", "refresh_hash", "expires_at")
     VALUES ($1, $2, $3, now() + interval '30 days')`,
    [userId, deviceHash, tokenHash],
  );

  return { userId, token: opts.isAdmin ? await adminSession(db.pool, AUTH_PEPPER, userId) : token };
}

describe('Role guard and per-user rate limiter (real Postgres)', () => {
  let db: ScratchDatabase;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
  });

  afterEach(async () => {
    await db.cleanup();
  });

  it('enforces customer, seller, driver, and admin roles', async () => {
    const customer = await createUserSession(db, { phone: '+919111111111' });
    const seller = await createUserSession(db, { phone: '+919111111112', makeSeller: true });
    const driver = await createUserSession(db, { phone: '+919111111113', makeDriver: true });
    const admin = await createUserSession(db, { phone: '+919111111114', isAdmin: true });

    const app = db.registerApp(await buildApp({
      pool: db.pool,
      corsOrigin: 'http://localhost:3000',
      otpPepper: 'test-otp-pepper-0123456789abcdef',
      authTokenPepper: AUTH_PEPPER,
      logLevel: 'silent',
      registerExtraRoutes: (instance, deps) => {
        const guard = (role: 'customer' | 'seller' | 'driver' | 'admin') =>
          createRequireRole(deps.pool, deps.authTokenPepper, [role], deps.nowFn);

        instance.get('/r/customer', { preHandler: [guard('customer')] }, async () => ({ ok: 'customer' }));
        instance.get('/r/seller', { preHandler: [guard('seller')] }, async () => ({ ok: 'seller' }));
        instance.get('/r/driver', { preHandler: [guard('driver')] }, async () => ({ ok: 'driver' }));
        instance.get('/admin/role-test', { preHandler: [guard('admin')] }, async () => ({ ok: 'admin' }));
      },
    }));

    // Customer allowed on /r/customer, forbidden on /r/seller, /r/driver, /admin/role-test
    expect((await app.inject({ method: 'GET', url: '/r/customer', headers: { authorization: `Bearer ${customer.token}` } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/r/seller', headers: { authorization: `Bearer ${customer.token}` } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/r/driver', headers: { authorization: `Bearer ${customer.token}` } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/admin/role-test', headers: { authorization: `Bearer ${customer.token}` } })).statusCode).toBe(403);

    // Seller, driver, admin access their guarded endpoints
    expect((await app.inject({ method: 'GET', url: '/r/seller', headers: { authorization: `Bearer ${seller.token}` } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/r/driver', headers: { authorization: `Bearer ${driver.token}` } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/admin/role-test', headers: { authorization: `Bearer ${admin.token}` } })).statusCode).toBe(200);

    // Unauthenticated gets 401
    expect((await app.inject({ method: 'GET', url: '/admin/role-test' })).statusCode).toBe(401);

    await app.close();
  });

  it('rate-limits authenticated users by session token hash (not IP) and falls back to IP when unauthenticated', async () => {
    // Configure tight rate limits in settings table to test cleanly without spamming
    await db.pool.query(
      `INSERT INTO "settings" ("key", "value", "description")
       VALUES
         ('rate_limit.max_requests', '3'::jsonb, 'test limit'),
         ('rate_limit.unauth_max_requests', '2'::jsonb, 'test unauth limit')
       ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value"`,
    );

    const userA = await createUserSession(db, { phone: '+919222222221' });
    const userB = await createUserSession(db, { phone: '+919222222222' });

    let nowMs = 1_700_000_000_000;
    const app = db.registerApp(await buildApp({
      pool: db.pool,
      corsOrigin: 'http://localhost:3000',
      otpPepper: 'test-otp-pepper-0123456789abcdef',
      authTokenPepper: AUTH_PEPPER,
      logLevel: 'silent',
      nowFn: () => nowMs,
    }));

    // User A makes 3 requests across DIFFERENT IPs -> shares the same token-hash bucket
    for (const ip of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) {
      const res = await app.inject({
        method: 'GET',
        url: '/auth/me',
        remoteAddress: ip,
        headers: { authorization: `Bearer ${userA.token}` },
      });
      expect(res.statusCode).toBe(200);
    }

    // User A's 4th request (even from a brand new IP) is rate-limited
    const userABlocked = await app.inject({
      method: 'GET',
      url: '/auth/me',
      remoteAddress: '10.0.0.4',
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(userABlocked.statusCode).toBe(429);

    // User B from the SAME IP as User A's first request is NOT blocked (separate token-hash bucket)
    const userBOk = await app.inject({
      method: 'GET',
      url: '/auth/me',
      remoteAddress: '10.0.0.1',
      headers: { authorization: `Bearer ${userB.token}` },
    });
    expect(userBOk.statusCode).toBe(200);

    // Unauthenticated requests fall back to IP limit (2)
    expect((await app.inject({ method: 'GET', url: '/auth/me', remoteAddress: '192.168.1.50' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/auth/me', remoteAddress: '192.168.1.50' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/auth/me', remoteAddress: '192.168.1.50' })).statusCode).toBe(429);

    // After window passes, User A is unblocked
    nowMs += 61_000;
    const userARecovered = await app.inject({
      method: 'GET',
      url: '/auth/me',
      remoteAddress: '10.0.0.4',
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(userARecovered.statusCode).toBe(200);

    await app.close();
  });

  it('respects TRUST_PROXY for unauthenticated X-Forwarded-For rate-limit buckets', async () => {
    const baseEnv = {
    NODE_ENV:'test',
      DATABASE_URL: 'postgres://u:p@localhost:5432/nijomart_test',
      OTP_PEPPER: 'test-otp-pepper-0123456789abcdef',
      AUTH_TOKEN_PEPPER: AUTH_PEPPER,
    };
    expect(()=>loadEnv({...baseEnv,NODE_ENV:undefined})).toThrow(/NODE_ENV/);
    expect(()=>loadEnv({...baseEnv,NODE_ENV:'demo'})).toThrow(/NODE_ENV/);
    expect(loadEnv(baseEnv).APP_BASE_URL).toBe('');
    expect(loadEnv(baseEnv).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...baseEnv, TRUST_PROXY: '' }).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...baseEnv, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...baseEnv, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);

    await db.pool.query(
      `INSERT INTO "settings" ("key", "value", "description")
       VALUES ('rate_limit.unauth_max_requests', '2'::jsonb, 'test unauth limit')
       ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value"`,
    );

    // 1. TRUST_PROXY = true -> two different X-Forwarded-For IPs get separate buckets
    const appTrusted = db.registerApp(await buildApp({
      pool: db.pool,
      corsOrigin: 'http://localhost:3000',
      otpPepper: 'test-otp-pepper-0123456789abcdef',
      authTokenPepper: AUTH_PEPPER,
      trustProxy: true,
      logLevel: 'silent',
    }));

    expect((await appTrusted.inject({ method: 'GET', url: '/auth/me', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.10' } })).statusCode).toBe(401);
    expect((await appTrusted.inject({ method: 'GET', url: '/auth/me', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.10' } })).statusCode).toBe(401);
    expect((await appTrusted.inject({ method: 'GET', url: '/auth/me', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.10' } })).statusCode).toBe(429);

    // Different X-Forwarded-For IP still has its own fresh bucket (gets 401, not 429)
    expect((await appTrusted.inject({ method: 'GET', url: '/auth/me', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.11' } })).statusCode).toBe(401);

    // 2. TRUST_PROXY = false -> ignores X-Forwarded-For and shares one socket IP bucket
    const appUntrusted = db.registerApp(await buildApp({
      pool: db.pool,
      corsOrigin: 'http://localhost:3000',
      otpPepper: 'test-otp-pepper-0123456789abcdef',
      authTokenPepper: AUTH_PEPPER,
      trustProxy: false,
      logLevel: 'silent',
    }));

    expect((await appUntrusted.inject({ method: 'GET', url: '/auth/me', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.10' } })).statusCode).toBe(401);
    expect((await appUntrusted.inject({ method: 'GET', url: '/auth/me', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.11' } })).statusCode).toBe(401);
    expect((await appUntrusted.inject({ method: 'GET', url: '/auth/me', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.12' } })).statusCode).toBe(429);
  });
});
