import fs from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import {
  assertSafeTestDatabaseUrl,
  createScratchDatabase,
  DRIVER_AUTH_TESTS_SQL_PATH,
  FEE_TESTS_SQL_PATH,
  MIGRATIONS_DIR,
  STEP2_TESTS_SQL_PATH,
  type ScratchDatabase,
} from './helpers/db.js';

describe('Migrations and V1/V2 schema integrity (real Postgres)', () => {
  let db: ScratchDatabase | undefined;

  afterEach(async () => {
    if (db) {
      await db.cleanup();
      db = undefined;
    }
  });

  it('refuses to run tests unless TEST_DATABASE_URL ends with _test', () => {
    expect(() => assertSafeTestDatabaseUrl(undefined)).toThrow(/TEST_DATABASE_URL/);
    expect(() =>
      assertSafeTestDatabaseUrl('postgres://user:pass@localhost:5432/nijomart'),
    ).toThrow(/must end with "_test"/);
    expect(() =>
      assertSafeTestDatabaseUrl('postgres://user:pass@localhost:5432/postgres'),
    ).toThrow(/must end with "_test"/);
    expect(
      assertSafeTestDatabaseUrl('postgres://user:pass@localhost:5432/nijomart_test').dbName,
    ).toBe('nijomart_test');
  });

  it('applies migrations 1 to 24 on a fresh DB, verifies 63 public tables, and passes all SQL test suites', async () => {
    db = await createScratchDatabase(false);

    const firstRun = await runMigrations(db.pool, MIGRATIONS_DIR);
    expect(firstRun.applied).toEqual([
      '20261202_000001_nijomart_v1.sql',
      '20261202_000002_driver_auth_and_commission.sql',
      '20261202_000003_auth_reset_email_cap.sql',
      '20261213_000004_seller_inventory.sql',
      '20261213_000005_order_placement.sql',
      '20261213_000006_payments.sql',
      '20261213_000007_refunds.sql',
      '20261213_000008_shop_review.sql',
      '20261215_000009_product_details.sql',
      '20261215_000010_seller_orders.sql',
      '20261216_000011_admin_access.sql',
      '20261217_000012_driver_availability.sql',
      '20261217_000013_dispatch.sql',
      '20261217_000014_driver_followup.sql',
      '20261217_000015_accounts.sql',
      '20261217_000016_driver_settlements.sql',
      '20261217_000017_driver_verification.sql',
      '20261217_000018_dispatch_windows.sql',
      '20261218_000019_delivery_recovery.sql',
      '20261218_000020_delivery_loads.sql',
      '20261219_000021_emergency_release.sql',
      '20261219_000022_driver_problems.sql',
      '20261219_000023_failed_delivery.sql',
      '20261219_000024_dispatch_pair_cap.sql',
    ]);
    expect(firstRun.skipped).toEqual([]);

    // Re-running migrations is idempotent
    const secondRun = await runMigrations(db.pool, MIGRATIONS_DIR);
    expect(secondRun.applied).toEqual([]);
    expect(secondRun.skipped).toEqual([
      '20261202_000001_nijomart_v1.sql',
      '20261202_000002_driver_auth_and_commission.sql',
      '20261202_000003_auth_reset_email_cap.sql',
      '20261213_000004_seller_inventory.sql',
      '20261213_000005_order_placement.sql',
      '20261213_000006_payments.sql',
      '20261213_000007_refunds.sql',
      '20261213_000008_shop_review.sql',
      '20261215_000009_product_details.sql',
      '20261215_000010_seller_orders.sql',
      '20261216_000011_admin_access.sql',
      '20261217_000012_driver_availability.sql',
      '20261217_000013_dispatch.sql',
      '20261217_000014_driver_followup.sql',
      '20261217_000015_accounts.sql',
      '20261217_000016_driver_settlements.sql',
      '20261217_000017_driver_verification.sql',
      '20261217_000018_dispatch_windows.sql',
      '20261218_000019_delivery_recovery.sql',
      '20261218_000020_delivery_loads.sql',
      '20261219_000021_emergency_release.sql',
      '20261219_000022_driver_problems.sql',
      '20261219_000023_failed_delivery.sql',
      '20261219_000024_dispatch_pair_cap.sql',
    ]);

    // 45 V1 tables + email_tokens + 6 from migration 4 + shop_fines + 3 admin tables + 5 account tables + delivery_returns + driver_problem_reports = 63 public domain tables (plus schema_migrations with RLS enabled)
    const tableCountRes = await db.pool.query<{ cnt: number }>(
      `SELECT count(*)::int AS "cnt"
       FROM pg_tables
       WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
    );
    expect(tableCountRes.rows[0]?.cnt).toBe(63);

    // Run V1 fee reference & schema self-tests
    const feeTestSql = await fs.readFile(FEE_TESTS_SQL_PATH, 'utf8');
    const feeRes = await db.pool.query<{ result: string }>(feeTestSql);
    const feeResults = Array.isArray(feeRes) ? feeRes : [feeRes];
    expect(feeResults[feeResults.length - 1]?.rows[0]?.result).toBe(
      'ALL NIJOMART SCHEMA TESTS PASSED',
    );

    // Run Migration 2 driver auth & commission tests
    const driverAuthSql = await fs.readFile(DRIVER_AUTH_TESTS_SQL_PATH, 'utf8');
    const authRes = await db.pool.query<{ result: string }>(driverAuthSql);
    const authResults = Array.isArray(authRes) ? authRes : [authRes];
    expect(authResults[authResults.length - 1]?.rows[0]?.result).toBe(
      'DRIVER AUTH + COMMISSION TESTS PASSED',
    );

    const step2Sql = await fs.readFile(STEP2_TESTS_SQL_PATH, 'utf8');
    const step2Res = await db.pool.query<{ result: string }>(step2Sql);
    const step2Results = Array.isArray(step2Res) ? step2Res : [step2Res];
    // the script ends with ROLLBACK, so the PASSED row is second to last
    expect(step2Results[step2Results.length - 2]?.rows[0]?.result).toBe('STEP 2 TESTS PASSED');
  });

  it('enforces device_sessions password_login_at and pin_failed_count constraints from migration 2', async () => {
    db = await createScratchDatabase(true);

    const userRes = await db.pool.query<{ id: string }>(
      'INSERT INTO "users" ("phone") VALUES ($1) RETURNING "id"',
      ['+919900000111'],
    );
    const userId = userRes.rows[0]!.id;

    await expect(
      db.pool.query(
        `INSERT INTO "device_sessions" ("user_id", "device_id_hash", "refresh_hash", "expires_at", "pin_failed_count")
         VALUES ($1, 'devhash', 'tokhash', now() + interval '30 days', -1)`,
        [userId],
      ),
    ).rejects.toThrow();

    const sessRes = await db.pool.query<{
      password_login_at: Date | null;
      pin_failed_count: number;
      pin_locked_until: Date | null;
    }>(
      `INSERT INTO "device_sessions"
         ("user_id", "device_id_hash", "refresh_hash", "expires_at", "password_login_at", "pin_failed_count", "pin_locked_until")
       VALUES ($1, 'devhash', 'tokhash', now() + interval '30 days', now(), 5, now() + interval '15 minutes')
       RETURNING "password_login_at", "pin_failed_count", "pin_locked_until"`,
      [userId],
    );
    expect(sessRes.rows[0]?.password_login_at).not.toBeNull();
    expect(sessRes.rows[0]?.pin_failed_count).toBe(5);
    expect(sessRes.rows[0]?.pin_locked_until).not.toBeNull();
  });
});
