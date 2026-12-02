import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { SmsSender } from '../src/services/sms.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

class CapturingSmsSender implements SmsSender {
  public sent: Array<{ phone: string; code: string }> = [];

  async sendOtp(phone: string, code: string): Promise<void> {
    this.sent.push({ phone, code });
  }
}

describe('Phone OTP auth flow (real Postgres)', () => {
  let db: ScratchDatabase;
  let sms: CapturingSmsSender;
  let nowMs: number;
  let app: FastifyInstance;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
    sms = new CapturingSmsSender();
    nowMs = 1_700_000_000_000;
    app = await buildApp({
      pool: db.pool,
      corsOrigin: 'http://localhost:3000',
      otpPepper: 'test-otp-pepper-0123456789abcdef',
      authTokenPepper: 'test-auth-pepper-0123456789abcdef',
      logLevel: 'silent',
      smsSender: sms,
      nowFn: () => nowMs,
    });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
  });

  it('stores OTP and session token ONLY as hashes and logs in via /auth/otp/verify', async () => {
    const reqRes = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone: '+919876543210', purpose: 'signup' },
    });
    expect(reqRes.statusCode).toBe(200);
    expect(sms.sent).toHaveLength(1);
    const code = sms.sent[0]!.code;
    expect(code).toMatch(/^[0-9]{6}$/);

    // Code must NOT be stored in plain text in otp_challenges
    const challengeRes = await db.pool.query<{ code_hash: string }>(
      'SELECT "code_hash" FROM "otp_challenges" WHERE "phone" = $1',
      ['+919876543210'],
    );
    expect(challengeRes.rows).toHaveLength(1);
    expect(challengeRes.rows[0]!.code_hash).not.toBe(code);
    expect(challengeRes.rows[0]!.code_hash).toHaveLength(64);

    const verifyRes = await app.inject({
      method: 'POST',
      url: '/auth/otp/verify',
      payload: {
        phone: '+919876543210',
        purpose: 'signup',
        code,
        deviceId: 'device-1234',
        fullName: 'Anish Test',
      },
    });
    expect(verifyRes.statusCode).toBe(200);
    const body = verifyRes.json<{ token: string; user: { id: string; phone: string } }>();
    expect(body.token.length).toBeGreaterThan(20);
    expect(body.user.phone).toBe('+919876543210');

    // Session token must be stored hashed in device_sessions
    const sessRes = await db.pool.query<{ refresh_hash: string }>(
      'SELECT "refresh_hash" FROM "device_sessions" WHERE "user_id" = $1',
      [body.user.id],
    );
    expect(sessRes.rows).toHaveLength(1);
    expect(sessRes.rows[0]!.refresh_hash).not.toBe(body.token);
    expect(sessRes.rows[0]!.refresh_hash).toHaveLength(64);

    const meRes = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json()).toEqual({
      userId: body.user.id,
      roles: ['customer'],
    });
  });

  it('enforces 30-second resend limit and max 3 requests per number per hour', async () => {
    const phone = '+919876543211';

    // 1st request succeeds
    const r1 = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone, purpose: 'signup' },
    });
    expect(r1.statusCode).toBe(200);

    // Immediate resend within 30s is rejected
    nowMs += 10_000;
    const rTooSoon = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone, purpose: 'signup' },
    });
    expect(rTooSoon.statusCode).toBe(429);

    // After 31s -> 2nd request succeeds
    nowMs += 21_000;
    const r2 = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone, purpose: 'signup' },
    });
    expect(r2.statusCode).toBe(200);

    // After another 31s -> 3rd request succeeds
    nowMs += 31_000;
    const r3 = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone, purpose: 'signup' },
    });
    expect(r3.statusCode).toBe(200);

    // After another 31s -> 4th request within the hour is rejected
    nowMs += 31_000;
    const r4 = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone, purpose: 'signup' },
    });
    expect(r4.statusCode).toBe(429);

    // After 1 hour passes from the 1st request -> allowed again
    nowMs += 3_600_000;
    const rAfterHour = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone, purpose: 'signup' },
    });
    expect(rAfterHour.statusCode).toBe(200);
  });

  it('rejects expired OTP after 5 minutes', async () => {
    const phone = '+919876543212';
    await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone, purpose: 'signup' },
    });
    const code = sms.sent[0]!.code;

    // Advance 5 minutes + 1 second
    nowMs += 301_000;
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/auth/otp/verify',
      payload: { phone, purpose: 'signup', code, deviceId: 'dev-expired' },
    });
    expect(verifyRes.statusCode).toBe(401);
    expect(verifyRes.json()).toEqual({ error: 'Unauthorized' });
  });

  it('locks out OTP challenge after 5 wrong tries even if the 6th try has the right code', async () => {
    const phone = '+919876543213';
    await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone, purpose: 'signup' },
    });
    const realCode = sms.sent[0]!.code;
    const wrongCode = realCode === '000000' ? '999999' : '000000';

    for (let i = 0; i < 5; i++) {
      const badRes = await app.inject({
        method: 'POST',
        url: '/auth/otp/verify',
        payload: { phone, purpose: 'signup', code: wrongCode, deviceId: 'dev-lock' },
      });
      expect(badRes.statusCode).toBe(401);
    }

    // Even the correct code is now rejected because attempts === 5
    const sixthRes = await app.inject({
      method: 'POST',
      url: '/auth/otp/verify',
      payload: { phone, purpose: 'signup', code: realCode, deviceId: 'dev-lock' },
    });
    expect(sixthRes.statusCode).toBe(401);
    expect(sixthRes.json()).toEqual({ error: 'Unauthorized' });
  });
});
