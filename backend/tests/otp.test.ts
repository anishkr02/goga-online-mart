import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { HttpError } from '../src/errors.js';
import { normalizePhone } from '../src/services/phone.js';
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
    app = db.registerApp(await buildApp({
      pool: db.pool,
      corsOrigin: 'http://localhost:3000',
      otpPepper: 'test-otp-pepper-0123456789abcdef',
      authTokenPepper: 'test-auth-pepper-0123456789abcdef',
      logLevel: 'silent',
      smsSender: sms,
      nowFn: () => nowMs,
    }));
  });

  afterEach(async () => {
    await db.cleanup();
  });

  it('revokes only the current device on logout', async () => {
    const phone = '+919876540001';
    const login = async (deviceId: string) => {
      await app.inject({ method: 'POST', url: '/auth/otp/request', payload: { phone } });
      const result = await app.inject({ method: 'POST', url: '/auth/otp/verify',
        payload: { phone, code: sms.sent.at(-1)!.code, deviceId } });
      return { authorization: 'Bearer ' + result.json().token };
    };
    const first = await login('device-one');
    nowMs += 61000;
    const second = await login('device-two');
    expect((await app.inject({ method: 'POST', url: '/auth/logout', headers: first })).statusCode).toBe(200);
    expect((await app.inject({ url: '/auth/me', headers: first })).statusCode).toBe(401);
    expect((await app.inject({ url: '/auth/me', headers: second })).statusCode).toBe(200);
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
    expect(reqRes.json().codeDigits).toBe(code.length);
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

  it('normalizes phone formats to +91XXXXXXXXXX, shares one hourly limit and user row, and rejects invalid numbers', async () => {
    expect(normalizePhone('9876543210')).toBe('+919876543210');
    expect(normalizePhone(' 91 (9876)-543 210 ')).toBe('+919876543210');
    expect(normalizePhone('+91 9876-543210')).toBe('+919876543210');
    expect(() => normalizePhone('1234567890')).toThrow(HttpError);
    expect(() => normalizePhone('+14155552671')).toThrow(HttpError);
    expect(() => normalizePhone('09876543210')).toThrow(HttpError);

    // Request 1 with 10-digit format; verify with 91-prefixed format (proves hash & DB use canonical +91...)
    const req1 = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone: '98765 43214', purpose: 'signup' },
    });
    expect(req1.statusCode).toBe(200);
    const code1 = sms.sent[0]!.code;

    const verify1 = await app.inject({
      method: 'POST',
      url: '/auth/otp/verify',
      payload: {
        phone: '(91) 9876-543214',
        purpose: 'signup',
        code: code1,
        deviceId: 'dev-norm-1',
      },
    });
    expect(verify1.statusCode).toBe(200);
    const body1 = verify1.json<{ user: { id: string; phone: string } }>();
    expect(body1.user.phone).toBe('+919876543214');

    // Request 2 with 91XXXXXXXXXX
    nowMs += 31_000;
    const req2 = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone: '919876543214', purpose: 'signup' },
    });
    expect(req2.statusCode).toBe(200);

    // Request 3 with +91XXXXXXXXXX, verify with 10-digit format -> same user row!
    nowMs += 31_000;
    const req3 = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone: '+91-98765-43214', purpose: 'signup' },
    });
    expect(req3.statusCode).toBe(200);
    const code3 = sms.sent[2]!.code;

    const verify3 = await app.inject({
      method: 'POST',
      url: '/auth/otp/verify',
      payload: {
        phone: '9876543214',
        purpose: 'signup',
        code: code3,
        deviceId: 'dev-norm-2',
      },
    });
    expect(verify3.statusCode).toBe(200);
    const body3 = verify3.json<{ user: { id: string; phone: string } }>();
    expect(body3.user.id).toBe(body1.user.id);
    expect(sms.sent.map(({ phone }) => phone)).toEqual([
      '+919876543214',
      '+919876543214',
      '+919876543214',
    ]);

    const challengeCount = await db.pool.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS "cnt" FROM "otp_challenges" WHERE "phone" = $1',
      ['+919876543214'],
    );
    expect(challengeCount.rows[0]!.cnt).toBe(3);

    const userCount = await db.pool.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS "cnt" FROM "users" WHERE "phone" = $1',
      ['+919876543214'],
    );
    expect(userCount.rows[0]!.cnt).toBe(1);

    // Request 4 in any format hits the shared 3/hour limit
    nowMs += 31_000;
    const req4 = await app.inject({
      method: 'POST',
      url: '/auth/otp/request',
      payload: { phone: '+919876543214', purpose: 'signup' },
    });
    expect(req4.statusCode).toBe(429);

    // Invalid phone numbers are rejected with 400 validation error before OtpService
    for (const badPhone of ['1234567890', '09876543214', '+14155552671', '98765', 'not-a-phone']) {
      const badReq = await app.inject({
        method: 'POST',
        url: '/auth/otp/request',
        payload: { phone: badPhone, purpose: 'signup' },
      });
      expect(badReq.statusCode).toBe(400);

      const badVerify = await app.inject({
        method: 'POST',
        url: '/auth/otp/verify',
        payload: { phone: badPhone, purpose: 'signup', code: '123456', deviceId: 'dev-bad' },
      });
      expect(badVerify.statusCode).toBe(400);
    }
  });
});

