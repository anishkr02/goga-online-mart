import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import { AdminAccess } from '../src/services/admin-access.js';
import { codeAt, base32, seal, unseal } from '../src/services/admin-totp.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const pepper = 'admin-test-only-0123456789';
const key = randomBytes(32).toString('hex');
const password = 'long test passphrase for admin';
const email = 'admin@example.test';
const seedOf = (s: string) => {
  const binary = Array.from(s, (c) =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'),
  ).join('');
  return Buffer.from(binary.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
};
it('matches RFC 6238 SHA1 vectors and authenticates the seed owner', () => {
  const seed = Buffer.from('12345678901234567890');
  expect(base32(seed)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  expect(codeAt(seed, 1)).toBe('287082');
  expect(codeAt(seed, Math.floor(1111111109 / 30))).toBe('081804');
  const k = Buffer.from(key, 'hex');
  const cipher = seal(k, 'alice', seed);
  expect(unseal(k, 'alice', cipher)).toEqual(seed);
  expect(() => unseal(k, 'bob', cipher)).toThrow();
});
describe('admin access with real PostgreSQL', () => {
  let db: ScratchDatabase, app: FastifyInstance, service: AdminAccess, now: number;
  let owner: { id: string; token: string }, other: typeof owner;
  const user = async (phone: string) => {
    const id = (
      await db.pool.query(
        'INSERT INTO users(phone,phone_verified_at) VALUES($1,now()) RETURNING id',
        [phone],
      )
    ).rows[0].id as string;
    const token = generateOpaqueToken();
    await db.pool.query(
      "INSERT INTO device_sessions(user_id,device_id_hash,refresh_hash,expires_at) VALUES($1,'dev',$2,now()+interval '2 days')",
      [id, hmacSha256Hex(pepper, token)],
    );
    return { id, token };
  };
  beforeEach(async () => {
    db = await createScratchDatabase(true);
    now = Date.now();
    service = new AdminAccess(db.pool, pepper, key, () => now);
    app = db.registerApp(
      await buildApp({
        pool: db.pool,
        authTokenPepper: pepper,
        adminTotpKey: key,
        otpPepper: pepper,
        corsOrigin: 'http://localhost:3000',
        logLevel: 'silent',
        nowFn: () => now,
      }),
    );
    owner = await user('+919876543210');
    other = await user('+919876543211');
  });
  afterEach(async () => {
    await db.cleanup();
  });
  const call = (
    url: string,
    token?: string,
    payload?: Record<string, unknown>,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'POST',
  ) =>
    app.inject({
      method,
      url,
      headers: token ? { authorization: 'Bearer ' + token } : {},
      payload,
    });
  const get = (url: string, token: string) => call(url, token, undefined, 'GET');
  const current = (seed: Buffer) => codeAt(seed, Math.floor(now / 30000));
  const enroll = async (person: typeof owner, token: string, address: string) => {
    const enrollment = await call('/admin/auth/enroll', person.token, { token });
    expect(enrollment.statusCode).toBe(200);
    expect(enrollment.headers['cache-control']).toBe('no-store');
    const seed = seedOf(enrollment.json().secret);
    const body = { password, token, code: current(seed) };
    expect((await call('/admin/auth/activate', person.token, body)).statusCode).toBe(200);
    expect((await call('/admin/auth/activate', person.token, body)).statusCode).toBe(401);
    now += 30000;
    const login = await call('/admin/auth/login', undefined, {
      email: address,
      password,
      code: current(seed),
    });
    expect(login.statusCode).toBe(200);
    return { seed, token: login.json().token as string };
  };
  const bootstrap = async () =>
    enroll(owner, (await service.invite(null, owner.id, email, 'super')).token, email);
  it('rejects a legacy admin flag and binds the invitation to one verified customer', async () => {
    await db.pool.query('UPDATE users SET is_admin=true');
    expect((await get('/admin/shops', owner.token)).statusCode).toBe(403);
    const { token } = await service.invite(null, owner.id, email, 'super');
    expect((await call('/admin/auth/enroll', other.token, { token })).statusCode).toBe(401);
    expect((await call('/admin/auth/enroll', undefined, { token })).statusCode).toBe(401);
    now += 3600000;
    expect((await call('/admin/auth/enroll', owner.token, { token })).statusCode).toBe(401);
  });
  it('allows one first admin and never persists clear credentials or bearer tokens', async () => {
    const a = await bootstrap();
    await expect(service.invite(null, other.id, 'two@example.test', 'super')).rejects.toThrow();
    const data = JSON.stringify(
      (
        await db.pool.query(
          'SELECT a.*,s.*,i.*,l.* FROM admin_accounts a,admin_sessions s,admin_invitations i,audit_logs l',
        )
      ).rows,
    );
    for (const secret of [password, a.token, base32(a.seed)]) expect(data).not.toContain(secret);
    expect((await get('/admin/shops', owner.token)).statusCode).toBe(403);
    expect((await get('/admin/shops', a.token)).statusCode).toBe(200);
    expect((await get('/seller/orders', a.token)).statusCode).toBe(403);
    expect((await call('/admin/auth/logout', a.token)).statusCode).toBe(200);
    expect((await get('/admin/accounts', a.token)).statusCode).toBe(401);
  });
  it('rejects a replay including two simultaneous login attempts', async () => {
    const a = await bootstrap();
    const login = () =>
      call('/admin/auth/login', undefined, { email, password, code: current(a.seed) });
    expect((await login()).statusCode).toBe(401);
    now += 30000;
    const results = await Promise.all([login(), login()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  });
  it('requires fresh verification, rotates the bearer and expires at 30 minutes idle', async () => {
    const a = await bootstrap();
    now += 300000;
    const invite = () => ({ userId: other.id, email: 'new@example.test', role: 'support' });
    expect((await call('/admin/invitations', a.token, invite())).statusCode).toBe(403);
    const rotated = await call('/admin/auth/reauthenticate', a.token, {
      email,
      password,
      code: current(a.seed),
    });
    expect(rotated.statusCode).toBe(200);
    const newToken = rotated.json().token;
    expect((await get('/admin/accounts', a.token)).statusCode).toBe(401);
    const i = (await call('/admin/invitations', newToken, invite())).json();
    expect(
      (await call('/admin/invitations/' + i.invitationId, newToken, undefined, 'DELETE'))
        .statusCode,
    ).toBe(200);
    expect((await call('/admin/auth/enroll', other.token, { token: i.token })).statusCode).toBe(
      401,
    );
    now += 1799999;
    expect((await get('/admin/accounts', newToken)).statusCode).toBe(200);
    now += 1800000;
    expect((await get('/admin/accounts', newToken)).statusCode).toBe(401);
  });
  it('limits operations access, revokes stale sessions on role changes and supports deactivation', async () => {
    const root = await bootstrap();
    const address = 'ops@example.test';
    const i = await call('/admin/invitations', root.token, {
      userId: other.id,
      email: address,
      role: 'operations',
    });
    expect(i.statusCode).toBe(200);
    const op = await enroll(other, i.json().token, address);
    expect((await get('/admin/shops', op.token)).statusCode).toBe(200);
    expect((await get('/admin/accounts', op.token)).statusCode).toBe(403);
    expect(
      (await call('/admin/invitations', op.token, { userId: owner.id, email, role: 'super' }))
        .statusCode,
    ).toBe(403);
    const edit = (id: string, enabled: boolean, roles?: string[]) =>
      call('/admin/accounts/' + id, root.token, { enabled, roles }, 'PATCH');
    expect((await edit(owner.id, false)).statusCode).toBe(403);
    expect((await edit(other.id, true, ['finance', 'support'])).statusCode).toBe(200);
    expect((await get('/admin/shops', op.token)).statusCode).toBe(401);
    now += 30000;
    const second = await service.login(address, password, current(op.seed));
    expect((await get('/admin/shops', second.token)).statusCode).toBe(403);
    expect((await get('/admin/auth/me', second.token)).json().roles.sort()).toEqual([
      'finance',
      'support',
    ]);
    expect((await edit(other.id, false)).statusCode).toBe(200);
    expect((await get('/admin/auth/me', second.token)).statusCode).toBe(401);
    expect((await get('/auth/me', other.token)).statusCode).toBe(200);
  });
  it('supports a second super admin and protects fine waivers after five minutes', async () => {
    const a = await bootstrap();
    const address = 'second@example.test';
    const i = await call('/admin/invitations', a.token, {
      userId: other.id,
      email: address,
      role: 'super',
    });
    const b = await enroll(other, i.json().token, address);
    expect((await get('/admin/accounts', b.token)).json().accounts).toHaveLength(2);
    now += 300000;
    expect(
      (await call('/admin/shop-orders/' + owner.id + '/exempt', b.token, { reason: 'outage' }))
        .statusCode,
    ).toBe(403);
    now += 8 * 3600000;
    await db.pool.query('UPDATE admin_sessions SET last_seen_at=$1', [new Date(now - 1000)]);
    expect((await get('/admin/accounts', b.token)).statusCode).toBe(401);
  });
  it('fails closed without the key and revokes enrollment after five wrong codes', async () => {
    await expect(
      new AdminAccess(db.pool, pepper, undefined).invite(null, owner.id, email, 'super'),
    ).rejects.toThrow();
    const { token } = await service.invite(null, owner.id, email, 'super');
    const seed = seedOf((await service.begin(owner.id, token)).secret);
    const used = [-1, 0, 1].map((d) => codeAt(seed, Math.floor(now / 30000) + d));
    const code = ['000001', '000002', '000003', '000004'].find((v) => !used.includes(v))!;
    for (let j = 0; j < 5; j++)
      expect(
        (await call('/admin/auth/activate', owner.token, { token, password, code })).statusCode,
      ).toBe(401);
    expect(
      (await call('/admin/auth/activate', owner.token, { token, password, code: current(seed) }))
        .statusCode,
    ).toBe(401);
  });
  it('locks repeated invalid passwords and permits login after the lock expires', async () => {
    const a = await bootstrap();
    now += 30000;
    for (let j = 0; j < 5; j++)
      await expect(service.login(email, password + 'wrong', current(a.seed))).rejects.toThrow();
    await expect(service.login(email, password, current(a.seed))).rejects.toThrow();
    now += 900001;
    expect((await service.login(email, password, current(a.seed))).token).toMatch(/^adm\./);
  });
});
