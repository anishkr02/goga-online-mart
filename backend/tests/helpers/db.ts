import { checkApiResponses } from './contract.js';
import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import { Pool } from 'pg';
import { runMigrations } from '../../src/db/migrate.js';
import { createPool } from '../../src/db/pool.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '../../..');
export const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');
export const FEE_TESTS_SQL_PATH = path.join(
  REPO_ROOT,
  'supabase',
  'tests',
  'nijomart_fee_reference_and_tests.sql',
);
export const DRIVER_AUTH_TESTS_SQL_PATH = path.join(
  REPO_ROOT,
  'supabase',
  'tests',
  'nijomart_driver_auth_tests.sql',
);
export const STEP2_TESTS_SQL_PATH = path.join(
  REPO_ROOT,
  'supabase',
  'tests',
  'nijomart_step2_tests.sql',
);

export interface ClosableApp {
  close(): Promise<unknown>;
}

export interface ScratchDatabase {
  pool: Pool;
  databaseUrl: string;
  registerApp: <T extends ClosableApp>(app: T) => T;
  registerPool: (extraPool: Pool) => Pool;
  cleanup: () => Promise<void>;
}

/**
 * Safety guard: refuse to run tests unless TEST_DATABASE_URL is set and its
 * database name ends with `_test`.
 */
export function assertSafeTestDatabaseUrl(rawUrl: string | undefined): {
  url: URL;
  dbName: string;
} {
  if (!rawUrl || rawUrl.trim().length === 0) {
    throw new Error(
      'TEST_DATABASE_URL must be set to run real PostgreSQL tests',
    );
  }
  const parsed = new URL(rawUrl);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run tests: database name "${dbName}" in TEST_DATABASE_URL must end with "_test"`,
    );
  }
  return { url: parsed, dbName };
}

async function endPoolSafely(pool: Pool): Promise<void> {
  if (!pool.ended) {
    await pool.end();
  }
}

/**
 * Provision an isolated fresh PostgreSQL database for a test suite.
 * Uses CREATE DATABASE / DROP DATABASE when permitted; falls back to resetting
 * `public` schema on the `_test` database otherwise.
 */
export async function createScratchDatabase(migrate = true): Promise<ScratchDatabase> {
  const { url: baseUrl, dbName } = assertSafeTestDatabaseUrl(
    process.env.TEST_DATABASE_URL,
  );
  const scratchDbName = `${dbName}_${crypto.randomBytes(4).toString('hex')}_test`;

  const adminUrl = new URL(baseUrl.toString());
  adminUrl.pathname = '/postgres';
  let adminPool = createPool(adminUrl.toString());

  let createdDedicatedDb = false;
  try {
    try {
      await adminPool.query(`CREATE DATABASE "${scratchDbName}"`);
      createdDedicatedDb = true;
    } catch {
      await endPoolSafely(adminPool);
      adminPool = createPool(baseUrl.toString());
      try {
        await adminPool.query(`CREATE DATABASE "${scratchDbName}"`);
        createdDedicatedDb = true;
      } catch {
        createdDedicatedDb = false;
      }
    }

    const apps: ClosableApp[] = [];
    const extraPools: Pool[] = [];

    const registerApp = <T extends ClosableApp>(app: T): T => {
      if ('addHook' in app) checkApiResponses(app as unknown as FastifyInstance);
      apps.push(app);
      return app;
    };

    const registerPool = (extraPool: Pool): Pool => {
      extraPools.push(extraPool);
      return extraPool;
    };

    const closeClientsFirst = async (primaryPool: Pool): Promise<void> => {
      for (const app of [...apps].reverse()) {
        await app.close();
      }
      for (const extraPool of [...extraPools].reverse()) {
        await endPoolSafely(extraPool);
      }
      await endPoolSafely(primaryPool);
    };

    if (createdDedicatedDb) {
      const scratchUrl = new URL(baseUrl.toString());
      scratchUrl.pathname = `/${scratchDbName}`;
      const databaseUrl = scratchUrl.toString();
      const pool = createPool(databaseUrl);
      if (migrate) {
        await runMigrations(pool, MIGRATIONS_DIR);
      }
      return {
        pool,
        databaseUrl,
        registerApp,
        registerPool,
        cleanup: async () => {
          // Close Fastify apps and all pools using the scratch DB BEFORE terminating/dropping it.
          await closeClientsFirst(pool);
          await adminPool.query(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [scratchDbName],
          );
          await adminPool.query(`DROP DATABASE IF EXISTS "${scratchDbName}"`);
          await endPoolSafely(adminPool);
        },
      };
    }

    const databaseUrl = baseUrl.toString();
    const pool = createPool(databaseUrl);
    await endPoolSafely(adminPool);
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    if (migrate) {
      await runMigrations(pool, MIGRATIONS_DIR);
    }
    return {
      pool,
      databaseUrl,
      registerApp,
      registerPool,
      cleanup: async () => {
        await closeClientsFirst(pool);
      },
    };
  } catch (err) {
    await endPoolSafely(adminPool).catch(() => undefined);
    throw err;
  }
}

