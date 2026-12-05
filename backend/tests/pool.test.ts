import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db/pool.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

describe('PostgreSQL pool error handling and scratch DB cleanup (real Postgres)', () => {
  let db: ScratchDatabase;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.cleanup();
  });

  it('registers a pool error handler that logs a short safe message and survives idle client termination', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const extraPool = db.registerPool(createPool(db.databaseUrl));

    expect(extraPool.listenerCount('error')).toBeGreaterThanOrEqual(1);

    // Check out a client, note its backend PID, and release it so it becomes idle in extraPool.
    const client = await extraPool.connect();
    const pidRes = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS "pid"');
    const idlePid = pidRes.rows[0]!.pid;
    client.release();

    // Terminate the idle backend connection from another pool; pg.Pool emits 'error' on extraPool.
    await db.pool.query('SELECT pg_terminate_backend($1)', [idlePid]);

    await vi.waitFor(() => {
      expect(errorSpy).toHaveBeenCalled();
    });

    const logged = String(errorSpy.mock.calls[0]?.[0] ?? '');
    expect(logged).toContain('PostgreSQL pool idle client error');
    expect(logged).not.toContain('postgres://');
    expect(logged).not.toContain('postgresql://');

    const parsedUrl = new URL(db.databaseUrl);
    if (parsedUrl.password) {
      expect(logged).not.toContain(decodeURIComponent(parsedUrl.password));
    }

    // Pool recovers and serves subsequent queries cleanly.
    const checkRes = await extraPool.query<{ ok: number }>('SELECT 1 AS "ok"');
    expect(checkRes.rows[0]?.ok).toBe(1);
  });

  it('closes registered Fastify apps and extra pools before terminating and dropping scratch DB', async () => {
    const events: string[] = [];
    const localDb = await createScratchDatabase(true);

    const app = localDb.registerApp(
      await buildApp({
        pool: localDb.pool,
        corsOrigin: 'http://localhost:3000',
        otpPepper: 'test-otp-pepper-0123456789abcdef',
        authTokenPepper: 'test-auth-pepper-0123456789abcdef',
        logLevel: 'silent',
      }),
    );
    app.addHook('onClose', async () => {
      events.push('app_closed');
    });

    const extraPool = localDb.registerPool(createPool(localDb.databaseUrl));
    await extraPool.query('SELECT 1');

    await localDb.cleanup();

    expect(events).toEqual(['app_closed']);
    expect(extraPool.ended).toBe(true);
    expect(localDb.pool.ended).toBe(true);
  });
});
