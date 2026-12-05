import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashCredential, hashEmailToken } from '../src/services/credentials.js';
import type { EmailPurpose, EmailSender } from '../src/services/email.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import type { SmsSender } from '../src/services/sms.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const AUTH_PEPPER = 'test-auth-pepper-0123456789abcdef';
const OTP_PEPPER = 'test-otp-pepper-0123456789abcdef';
const PASSWORD = 'StrongPass9!';

class CapturingEmailSender implements EmailSender {
  public sent: Array<{ to: string; purpose: EmailPurpose; link: string }> = [];

  async sendEmail(to: string, purpose: EmailPurpose, link: string): Promise<void> {
    this.sent.push({ to, purpose, link });
  }
}

class CapturingSmsSender implements SmsSender {
  public sent: Array<{ phone: string; code: string }> = [];

  async sendOtp(phone: string, code: string): Promise<void> {
    this.sent.push({ phone, code });
  }
}

describe('Driver registration and credential auth (real Postgres)', () => {
  let db: ScratchDatabase;
  let email: CapturingEmailSender;
  let sms: CapturingSmsSender;
  let nowMs: number;
  let app: FastifyInstance;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
    email = new CapturingEmailSender();
    sms = new CapturingSmsSender();
    nowMs = Date.now();
    await setSetting('auth.lock_minutes', 1);
    app = await createApp();
  });

  afterEach(async () => {
    await db.cleanup();
  });

  async function setSetting(key: string, value: number): Promise<void> {
    await db.pool.query(
      'UPDATE "settings" SET "value" = $2::jsonb WHERE "key" = $1',
      [key, JSON.stringify(value)],
    );
  }

  async function createApp(): Promise<FastifyInstance> {
    return db.registerApp(await buildApp({
      pool: db.pool,
      corsOrigin: 'http://localhost:3000',
      appBaseUrl: 'https://app.example.test',
      otpPepper: OTP_PEPPER,
      authTokenPepper: AUTH_PEPPER,
      emailSender: email,
      smsSender: sms,
      logLevel: 'silent',
      nowFn: () => nowMs,
      registerExtraRoutes: (instance, deps) => {
        instance.get(
          '/driver/approved-only',
          { preHandler: [deps.createRequireApprovedDriver()] },
          async () => ({ ok: true }),
        );
      },
    }));
  }

  async function createUser(options: {
    phone: string;
    email?: string;
    password?: string;
    isActive?: boolean;
    deleted?: boolean;
    driverStatus?: 'pending' | 'approved' | 'suspended' | 'removed';
  }): Promise<{ id: string; token: string; deviceId: string; phone: string; email: string }> {
    const passwordHash = options.password ? await hashCredential(options.password) : null;
    const userRes = await db.pool.query<{ id: string }>(
      `INSERT INTO "users"
         ("phone", "email", "full_name", "phone_verified_at", "password_hash", "password_set_at",
          "is_active", "deleted_at")
       VALUES ($1, $2, 'Driver Test', $3, $4, $3, $5, $6)
       RETURNING "id"`,
      [
        options.phone,
        options.email ?? null,
        new Date(nowMs),
        passwordHash,
        options.isActive ?? true,
        options.deleted ? new Date(nowMs) : null,
      ],
    );
    const userId = userRes.rows[0]!.id;
    if (options.driverStatus) {
      await db.pool.query(
        `INSERT INTO "driver_profiles" ("user_id", "vehicle_type", "bag_capacity_units", "status")
         VALUES ($1, 'bike', 3, $2)`,
        [userId, options.driverStatus],
      );
    }

    const token = generateOpaqueToken();
    const deviceId = `device-${userId.slice(0, 8)}`;
    await db.pool.query(
      `INSERT INTO "device_sessions"
         ("user_id", "device_id_hash", "refresh_hash", "expires_at")
       VALUES ($1, $2, $3, $4)`,
      [
        userId,
        hmacSha256Hex(AUTH_PEPPER, deviceId),
        hmacSha256Hex(AUTH_PEPPER, token),
        new Date(nowMs + 86_400_000),
      ],
    );
    return { id: userId, token, deviceId, phone: options.phone, email: options.email ?? '' };
  }

  async function register(
    session: { token: string },
    emailAddress: string,
    password = PASSWORD,
  ) {
    return app.inject({
      method: 'POST',
      url: '/driver/register',
      headers: { authorization: `Bearer ${session.token}` },
      payload: {
        fullName: 'Test Driver',
        email: emailAddress,
        password,
        vehicleType: 'bike',
      },
    });
  }

  function tokenFromLink(link: string): string {
    return new URL(link).searchParams.get('token')!;
  }

  it('uses the existing driver_register phone OTP flow before driver registration', async () => {
    const request = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone: '9876543210', purpose: 'driver_register' },
    });
    expect(request.statusCode).toBe(200);
    const verify = await app.inject({
      method: 'POST',
      url: '/auth/otp/verify',
      payload: {
        phone: '+91-98765-43210',
        purpose: 'driver_register',
        code: sms.sent[0]!.code,
        deviceId: 'otp-driver-device',
        fullName: 'OTP Driver',
      },
    });
    expect(verify.statusCode).toBe(200);
    const session = verify.json<{ token: string; user: { id: string; phone: string } }>();
    expect(session.user.phone).toBe('+919876543210');
    expect((await register({ token: session.token }, 'otp-driver@example.test')).statusCode).toBe(200);
    const user = await db.pool.query<{ phone_verified_at: Date | null }>(
      'SELECT "phone_verified_at" FROM "users" WHERE "id" = $1',
      [session.user.id],
    );
    expect(user.rows[0]?.phone_verified_at).not.toBeNull();
  });

  async function login(phone: string, password: string, deviceId = 'driver-device-1') {
    return app.inject({
      method: 'POST',
      url: '/driver/login',
      payload: { phone, password, deviceId },
    });
  }

  async function setPin(sessionToken: string, password: string, pin: string) {
    return app.inject({
      method: 'POST',
      url: '/driver/pin/set',
      headers: { authorization: `Bearer ${sessionToken}` },
      payload: { password, pin },
    });
  }

  it('enforces every password rule and stores an Argon2id hash', async () => {
    const user = await createUser({ phone: '+919876543201' });
    const invalidPasswords = [
      'Aa1!',
      'lowercase1!',
      'UPPERCASE1!',
      'NoDigit!!',
      'NoSpecial1',
      'Has919876543201!',
      `A${'a'.repeat(127)}1!`,
    ];

    for (const password of invalidPasswords) {
      const response = await register(user, 'driver@example.test', password);
      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: string }>().error)
        .toContain('Password must be');
    }

    const valid = await register(user, 'driver@example.test');
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toEqual({ ok: true });

    const stored = await db.pool.query<{
      password_hash: string;
      password_set_at: Date;
      email: string;
    }>(
      'SELECT "password_hash", "password_set_at", "email" FROM "users" WHERE "id" = $1',
      [user.id],
    );
    expect(stored.rows[0]!.password_hash).toMatch(/^\$argon2id\$/);
    expect(stored.rows[0]!.password_hash).not.toBe(PASSWORD);
    expect(stored.rows[0]!.password_set_at).not.toBeNull();
    expect(stored.rows[0]!.email).toBe('driver@example.test');
  });

  it('registers a pending driver, hides duplicate emails, and verifies email once with expiry', async () => {
    const first = await createUser({ phone: '+919876543202' });
    const second = await createUser({ phone: '+919876543203' });
    const firstResult = await register(first, 'Unique@example.test');
    const duplicateResult = await register(second, 'unique@EXAMPLE.test');
    expect(firstResult.statusCode).toBe(200);
    expect(duplicateResult.statusCode).toBe(200);
    expect(duplicateResult.json()).toEqual(firstResult.json());
    expect(email.sent).toHaveLength(1);

    const profile = await db.pool.query<{ status: string }>(
      'SELECT "status" FROM "driver_profiles" WHERE "user_id" = $1',
      [first.id],
    );
    expect(profile.rows[0]?.status).toBe('pending');

    const rawToken = tokenFromLink(email.sent[0]!.link);
    const storedToken = await db.pool.query<{ token_hash: string }>(
      'SELECT "token_hash" FROM "email_tokens" WHERE "user_id" = $1',
      [first.id],
    );
    expect(storedToken.rows[0]!.token_hash).toBe(hashEmailToken(AUTH_PEPPER, rawToken));

    const verified = await app.inject({
      method: 'POST',
      url: '/driver/email/verify',
      payload: { token: rawToken },
    });
    expect(verified.statusCode).toBe(200);
    const reused = await app.inject({
      method: 'POST',
      url: '/driver/email/verify',
      payload: { token: rawToken },
    });
    expect(reused.statusCode).toBe(401);

    await setSetting('auth.email_token_minutes', 1);
    nowMs += 60_001;
    const expiring = await createUser({ phone: '+919876543204' });
    await register(expiring, 'expiring@example.test');
    const expiredToken = tokenFromLink(email.sent[1]!.link);
    nowMs += 60_001;
    const expired = await app.inject({
      method: 'POST',
      url: '/driver/email/verify',
      payload: { token: expiredToken },
    });
    expect(expired.statusCode).toBe(401);
  });

  it('logs in pending drivers, uses generic credentials errors, rejects inactive users, and requires approval for gated routes', async () => {
    const pending = await createUser({
      phone: '+919876543205',
      password: PASSWORD,
      driverStatus: 'pending',
    });
    const valid = await login('+91 98765-43205', PASSWORD);
    expect(valid.statusCode).toBe(200);
    const token = valid.json<{ token: string }>().token;
    const auth = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(auth.json<{ roles: string[] }>().roles).toContain('driver');
    expect((await app.inject({
      method: 'GET',
      url: '/driver/approved-only',
      headers: { authorization: `Bearer ${token}` },
    })).statusCode).toBe(403);
    const approved = await createUser({
      phone: '+919876543212',
      password: PASSWORD,
      driverStatus: 'approved',
    });
    const approvedLogin = await login(approved.phone, PASSWORD);
    expect(approvedLogin.statusCode).toBe(200);
    expect((await app.inject({
      method: 'GET',
      url: '/driver/approved-only',
      headers: { authorization: `Bearer ${approvedLogin.json<{ token: string }>().token}` },
    })).statusCode).toBe(200);

    const wrongPassword = await login(pending.phone, 'WrongPass1!');
    const unknownPhone = await login('+919876543299', 'WrongPass1!');
    expect(unknownPhone.statusCode).toBe(wrongPassword.statusCode);
    expect(unknownPhone.json()).toEqual(wrongPassword.json());

    const inactive = await createUser({
      phone: '+919876543206',
      password: PASSWORD,
      driverStatus: 'approved',
      isActive: false,
    });
    const inactiveLogin = await login(inactive.phone, PASSWORD);
    expect(inactiveLogin.statusCode).toBe(401);
    expect(inactiveLogin.json()).toEqual(unknownPhone.json());

    const deleted = await createUser({
      phone: '+919876543210',
      password: PASSWORD,
      driverStatus: 'approved',
      deleted: true,
    });
    const deletedLogin = await login(deleted.phone, PASSWORD);
    expect(deletedLogin.statusCode).toBe(401);
    expect(deletedLogin.json()).toEqual(unknownPhone.json());
  });

  it('locks password login by phone across IPs and unlocks using the configured duration', async () => {
    const user = await createUser({
      phone: '+919876543207',
      password: PASSWORD,
      driverStatus: 'pending',
    });
    const wrongPassword = 'WrongPass1!';
    for (let i = 0; i < 4; i += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/driver/login',
        remoteAddress: `198.51.100.${i + 1}`,
        payload: { phone: user.phone, password: wrongPassword, deviceId: `wrong-device-${i}` },
      });
      expect(response.statusCode).toBe(401);
    }
    const fifth = await app.inject({
      method: 'POST',
      url: '/driver/login',
      remoteAddress: '198.51.100.5',
      payload: { phone: user.phone, password: wrongPassword, deviceId: 'wrong-device-5' },
    });
    expect(fifth.statusCode).toBe(429);
    expect((await login(user.phone, PASSWORD)).statusCode).toBe(429);

    nowMs += 60_001;
    expect((await login(user.phone, PASSWORD)).statusCode).toBe(200);
  });

  it('allows PIN only on a password-authenticated device and locks the PIN per device', async () => {
    const user = await createUser({
      phone: '+919876543208',
      password: PASSWORD,
      driverStatus: 'pending',
    });
    const prePasswordSet = await setPin(user.token, PASSWORD, '5729');
    expect(prePasswordSet.statusCode).toBe(401);

    const passwordLogin = await login(user.phone, PASSWORD, 'trusted-device');
    expect(passwordLogin.statusCode).toBe(200);
    const passwordSessionToken = passwordLogin.json<{ token: string }>().token;

    for (let i = 0; i < 4; i += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/driver/login/pin',
        remoteAddress: `203.0.114.${i + 1}`,
        payload: { phone: user.phone, pin: '5729', deviceId: 'new-device' },
      });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: 'Use password login on this device' });
    }
    const newDeviceThrottled = await app.inject({
      method: 'POST',
      url: '/driver/login/pin',
      remoteAddress: '203.0.114.5',
      payload: { phone: user.phone, pin: '5729', deviceId: 'new-device' },
    });
    expect(newDeviceThrottled.statusCode).toBe(429);
    nowMs += 60_001;

    for (const trivialPin of ['0000', '1111', '1234', '4321']) {
      const rejected = await setPin(passwordSessionToken, PASSWORD, trivialPin);
      expect(rejected.statusCode).toBe(400);
    }
    expect((await setPin(passwordSessionToken, PASSWORD, '5729')).statusCode).toBe(200);

    const pinHash = await db.pool.query<{ pin_hash: string }>(
      'SELECT "pin_hash" FROM "users" WHERE "id" = $1',
      [user.id],
    );
    expect(pinHash.rows[0]!.pin_hash).toMatch(/^\$argon2id\$/);
    expect(pinHash.rows[0]!.pin_hash).not.toBe('5729');

    const newDevice = await app.inject({
      method: 'POST',
      url: '/driver/login/pin',
      payload: { phone: user.phone, pin: '5729', deviceId: 'untrusted-device' },
    });
    expect(newDevice.statusCode).toBe(401);
    expect(newDevice.json()).toEqual({ error: 'Use password login on this device' });

    for (let i = 0; i < 4; i += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/driver/login/pin',
        remoteAddress: `203.0.113.${i + 1}`,
        payload: { phone: user.phone, pin: '1111', deviceId: 'trusted-device' },
      });
      expect(response.statusCode).toBe(401);
    }
    const fifth = await app.inject({
      method: 'POST',
      url: '/driver/login/pin',
      remoteAddress: '203.0.113.5',
      payload: { phone: user.phone, pin: '1111', deviceId: 'trusted-device' },
    });
    expect(fifth.statusCode).toBe(429);
    expect((await app.inject({
      method: 'POST',
      url: '/driver/login/pin',
      payload: { phone: user.phone, pin: '5729', deviceId: 'trusted-device' },
    })).statusCode).toBe(429);

    const counters = await db.pool.query<{
      pin_failed_count: number;
      pin_locked_until: Date | null;
    }>(
      `SELECT "pin_failed_count", "pin_locked_until"
       FROM "device_sessions" WHERE "user_id" = $1
         AND "device_id_hash" = $2`,
      [user.id, hmacSha256Hex(AUTH_PEPPER, 'trusted-device')],
    );
    expect(counters.rows[0]?.pin_failed_count).toBe(5);
    expect(counters.rows[0]?.pin_locked_until).not.toBeNull();

    nowMs += 60_001;
    expect((await app.inject({
      method: 'POST',
      url: '/driver/login/pin',
      payload: { phone: user.phone, pin: '5729', deviceId: 'trusted-device' },
    })).statusCode).toBe(200);
  });

  it('keeps forgot-password responses generic, caps reset emails, and reset revokes sessions and clears PIN', async () => {
    const user = await createUser({
      phone: '+919876543209',
      email: 'reset@example.test',
      password: PASSWORD,
      driverStatus: 'pending',
    });
    const session = await login(user.phone, PASSWORD, 'reset-device');
    expect(session.statusCode).toBe(200);
    const sessionToken = session.json<{ token: string }>().token;
    expect((await setPin(sessionToken, PASSWORD, '5729')).statusCode).toBe(200);

    const unknown = await app.inject({
      method: 'POST',
      url: '/driver/password/forgot',
      payload: { email: 'unknown@example.test' },
    });
    const first = await app.inject({
      method: 'POST',
      url: '/driver/password/forgot',
      payload: { email: user.email },
    });
    expect(unknown.statusCode).toBe(200);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual(unknown.json());
    for (let i = 0; i < 2; i += 1) {
      expect((await app.inject({
        method: 'POST',
        url: '/driver/password/forgot',
        payload: { email: user.email },
      })).statusCode).toBe(200);
    }
    const capped = await app.inject({
      method: 'POST',
      url: '/driver/password/forgot',
      payload: { email: user.email },
    });
    expect(capped.json()).toEqual(unknown.json());
    expect(email.sent.filter((item) => item.purpose === 'reset_password')).toHaveLength(3);

    const resetToken = tokenFromLink(email.sent.at(-1)!.link);
    const stored = await db.pool.query<{ token_hash: string }>(
      `SELECT "token_hash" FROM "email_tokens"
       WHERE "user_id" = $1 AND "purpose" = 'reset_password' AND "token_hash" = $2`,
      [user.id, hashEmailToken(AUTH_PEPPER, resetToken)],
    );
    expect(stored.rows[0]!.token_hash).toBe(hashEmailToken(AUTH_PEPPER, resetToken));

    const secondSession = await login(user.phone, PASSWORD, 'reset-device-2');
    expect(secondSession.statusCode).toBe(200);
    await db.pool.query(
      `UPDATE "users"
       SET "failed_login_count" = 2, "locked_until" = $2
       WHERE "id" = $1`,
      [user.id, new Date(nowMs + 3_600_000)],
    );
    await db.pool.query(
      `UPDATE "device_sessions"
       SET "pin_failed_count" = 2, "pin_locked_until" = $2
       WHERE "user_id" = $1`,
      [user.id, new Date(nowMs + 3_600_000)],
    );
    const invalidReset = await app.inject({
      method: 'POST',
      url: '/driver/password/reset',
      payload: { token: resetToken, newPassword: 'lowercase1!' },
    });
    expect(invalidReset.statusCode).toBe(400);
    const reset = await app.inject({
      method: 'POST',
      url: '/driver/password/reset',
      payload: { token: resetToken, newPassword: 'NewStrong8!' },
    });
    expect(reset.statusCode).toBe(200);

    const reused = await app.inject({
      method: 'POST',
      url: '/driver/password/reset',
      payload: { token: resetToken, newPassword: 'AnotherStrong8!' },
    });
    expect(reused.statusCode).toBe(401);
    const userState = await db.pool.query<{
      pin_hash: string | null;
      failed_login_count: number;
      locked_until: Date | null;
      password_hash: string;
    }>(
      `SELECT "pin_hash", "failed_login_count", "locked_until", "password_hash"
       FROM "users" WHERE "id" = $1`,
      [user.id],
    );
    expect(userState.rows[0]?.pin_hash).toBeNull();
    expect(userState.rows[0]?.failed_login_count).toBe(0);
    expect(userState.rows[0]?.locked_until).toBeNull();
    expect(userState.rows[0]?.password_hash).toMatch(/^\$argon2id\$/);

    const sessions = await db.pool.query<{
      revoked_at: Date | null;
      pin_failed_count: number;
      pin_locked_until: Date | null;
    }>(
      `SELECT "revoked_at", "pin_failed_count", "pin_locked_until"
       FROM "device_sessions" WHERE "user_id" = $1`,
      [user.id],
    );
    expect(sessions.rows.length).toBeGreaterThanOrEqual(2);
    expect(sessions.rows.every((row) => row.revoked_at !== null)).toBe(true);
    expect(sessions.rows.every((row) => row.pin_failed_count === 0)).toBe(true);
    expect(sessions.rows.every((row) => row.pin_locked_until === null)).toBe(true);
    expect((await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${sessionToken}` },
    })).statusCode).toBe(401);

    expect((await login(user.phone, 'NewStrong8!')).statusCode).toBe(200);
    expect((await login(user.phone, PASSWORD)).statusCode).toBe(401);
    expect((await app.inject({
      method: 'POST',
      url: '/driver/login/pin',
      payload: { phone: user.phone, pin: '5729', deviceId: 'reset-device' },
    })).statusCode).toBe(401);
  });

  it('rejects an expired password reset token', async () => {
    await setSetting('auth.reset_token_minutes', 1);
    const user = await createUser({
      phone: '+919876543211',
      email: 'expired-reset@example.test',
      password: PASSWORD,
      driverStatus: 'pending',
    });
    const original = await db.pool.query<{ password_hash: string }>(
      'SELECT "password_hash" FROM "users" WHERE "id" = $1',
      [user.id],
    );
    await app.inject({
      method: 'POST',
      url: '/driver/password/forgot',
      payload: { email: 'expired-reset@example.test' },
    });
    const token = tokenFromLink(email.sent[0]!.link);
    nowMs += 60_001;
    const expired = await app.inject({
      method: 'POST',
      url: '/driver/password/reset',
      payload: { token, newPassword: 'NewStrong8!' },
    });
    expect(expired.statusCode).toBe(401);
    const state = await db.pool.query<{ password_hash: string }>(
      'SELECT "password_hash" FROM "users" WHERE "id" = $1',
      [user.id],
    );
    expect(state.rows[0]!.password_hash).toBe(original.rows[0]!.password_hash);
  });
});
