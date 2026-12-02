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

export interface ScratchDatabase {
  pool: Pool;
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
      await adminPool.end();
      adminPool = createPool(baseUrl.toString());
      try {
        await adminPool.query(`CREATE DATABASE "${scratchDbName}"`);
        createdDedicatedDb = true;
      } catch {
        createdDedicatedDb = false;
      }
    }

    if (createdDedicatedDb) {
      const scratchUrl = new URL(baseUrl.toString());
      scratchUrl.pathname = `/${scratchDbName}`;
      const pool = createPool(scratchUrl.toString());
      if (migrate) {
        await runMigrations(pool, MIGRATIONS_DIR);
      }
      return {
        pool,
        cleanup: async () => {
          await pool.end();
          await adminPool.query(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [scratchDbName],
          );
          await adminPool.query(`DROP DATABASE IF EXISTS "${scratchDbName}"`);
          await adminPool.end();
        },
      };
    }

    const pool = createPool(baseUrl.toString());
    await adminPool.end();
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    if (migrate) {
      await runMigrations(pool, MIGRATIONS_DIR);
    }
    return {
      pool,
      cleanup: async () => {
        await pool.end();
      },
    };
  } catch (err) {
    await adminPool.end().catch(() => undefined);
    throw err;
  }
}
