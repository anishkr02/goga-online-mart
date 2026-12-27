import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const ORIGIN = 'http://localhost:3000';

describe('Health, generic error bodies, and CORS headers on errors (real Postgres)', () => {
  let db: ScratchDatabase;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
  });

  afterEach(async () => {
    await db.cleanup();
  });

  it('returns /health status without secrets or PII', async () => {
    const app = db.registerApp(await buildApp({
      pool: db.pool,
      corsOrigin: ORIGIN,
      otpPepper: 'test-otp-pepper-0123456789abcdef',
      authTokenPepper: 'test-auth-pepper-0123456789abcdef',
      logLevel: 'silent',
    }));

    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: ORIGIN },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'ok' });
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    await app.close();
  });

  it('returns generic 401 and 500 bodies WITH CORS headers', async () => {
    const app = db.registerApp(await buildApp({
      pool: db.pool,
      corsOrigin: ORIGIN,
      otpPepper: 'test-otp-pepper-0123456789abcdef',
      authTokenPepper: 'test-auth-pepper-0123456789abcdef',
      logLevel: 'silent',
      registerExtraRoutes: (instance) => {
        instance.get('/test/boom', async () => {
          throw new Error('sensitive postgres password or internal stack info');
        });
      },
    }));

    // 401 on missing/invalid auth still has CORS headers and generic message
    const unauthRes = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: {
        origin: ORIGIN,
        authorization: 'Bearer invalid-token',
      },
    });
    expect(unauthRes.statusCode).toBe(401);
    expect(unauthRes.json()).toEqual({ error: 'Unauthorized' });
    expect(unauthRes.headers['access-control-allow-origin']).toBe(ORIGIN);

    // 500 hides internal details and still carries CORS headers
    const boomRes = await app.inject({
      method: 'GET',
      url: '/test/boom',
      headers: { origin: ORIGIN },
    });
    expect(boomRes.statusCode).toBe(500);
    for (const response of [unauthRes, boomRes]) {
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-frame-options']).toBe('DENY');
      expect(response.headers['referrer-policy']).toBe('no-referrer');
      expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    }
    expect(boomRes.json()).toEqual({ error: 'Internal server error' });
    expect(boomRes.body).not.toContain('sensitive');
    expect(boomRes.headers['access-control-allow-origin']).toBe(ORIGIN);

    await app.close();
  });
});
