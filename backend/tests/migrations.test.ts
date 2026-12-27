import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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

  it('applies migrations 1 to 24 and 30 to 50 on a fresh DB, verifies 80 public tables, and passes all SQL test suites', async () => {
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
      '20261219_000030_seller_bill_schedule.sql',
      '20261219_000031_seller_bills.sql',
      '20261219_000032_seller_payment_reference.sql',
      '20261220_000040_driver_offer_push.sql',
      '20261221_000033_seller_partial_hold.sql',
      '20261221_000034_structured_customer_claims.sql',
      '20261221_000035_manual_driver_payouts.sql',
      '20261221_000036_v1_financial_ledger.sql',
      '20261221_000037_driver_offboarding.sql',
      '20261221_000038_statement_cancel_commission_reversal.sql',
      '20261221_000039_recovery_financial_allocation.sql',
      '20261221_000041_device_session_refresh_hash_index.sql',
      '20261222_000042_customer_password_auth.sql',
      '20261224_000043_onboarding_and_role_grants.sql',
      '20261224_000044_session_audience.sql',
      '20261224_000045_operator_activation.sql',
      '20261224_000046_driver_manual_checks.sql',
      '20261225_000047_return_resolution_retry.sql',
      '20261226_000048_account_recovery.sql',
      '20261226_000049_customer_login_codes.sql',
      '20261227_000050_customer_pin_only.sql',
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
      '20261219_000030_seller_bill_schedule.sql',
      '20261219_000031_seller_bills.sql',
      '20261219_000032_seller_payment_reference.sql',
      '20261220_000040_driver_offer_push.sql',
      '20261221_000033_seller_partial_hold.sql',
      '20261221_000034_structured_customer_claims.sql',
      '20261221_000035_manual_driver_payouts.sql',
      '20261221_000036_v1_financial_ledger.sql',
      '20261221_000037_driver_offboarding.sql',
      '20261221_000038_statement_cancel_commission_reversal.sql',
      '20261221_000039_recovery_financial_allocation.sql',
      '20261221_000041_device_session_refresh_hash_index.sql',
      '20261222_000042_customer_password_auth.sql',
      '20261224_000043_onboarding_and_role_grants.sql',
      '20261224_000044_session_audience.sql',
      '20261224_000045_operator_activation.sql',
      '20261224_000046_driver_manual_checks.sql',
      '20261225_000047_return_resolution_retry.sql',
      '20261226_000048_account_recovery.sql',
      '20261226_000049_customer_login_codes.sql',
      '20261227_000050_customer_pin_only.sql',
    ]);

    // 45 V1 tables + email_tokens + 6 from migration 4 + shop_fines + 3 admin tables + 5 account tables + delivery_returns + driver_problem_reports + seller_bill_runs + driver_offboarding_requests + cancelled_driver_payout_lines + two push tables = 68 public domain tables (plus schema_migrations with RLS enabled)
    const tableCountRes = await db.pool.query<{ cnt: number }>(
      `SELECT count(*)::int AS "cnt"
       FROM pg_tables
       WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
    );
    expect(tableCountRes.rows[0]?.cnt).toBe(80);
    const rounding=(await db.pool.query(`SELECT seller_claim_charge(50000,50000,2500)::text AS full,
      seller_claim_charge(30000,60000,3000)::text AS partial,
      seller_claim_charge(1,2,1)::text AS half,
      seller_claim_charge(100,100,0)::text AS zero_commission,
      seller_claim_charge(101,100,10) AS invalid`)).rows[0];
    expect(rounding).toEqual({full:'47500',partial:'28500',half:'0',zero_commission:'100',invalid:null});

    const index = await db.pool.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='device_sessions' AND indexname='device_sessions_refresh_hash_idx'",
    );
    expect(index.rows[0]?.indexdef).toMatch(/CREATE INDEX .* ON public\.device_sessions USING btree \(refresh_hash\)/);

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

  const pushFile = '20261220_000040_driver_offer_push.sql';
  const indexFile = '20261221_000041_device_session_refresh_hash_index.sql';
  const customerFile = '20261222_000042_customer_password_auth.sql';
  const audienceFile = '20261224_000044_session_audience.sql';
  const onboardingFile = '20261224_000043_onboarding_and_role_grants.sql';
  const activationFile = '20261224_000045_operator_activation.sql';
  const manualCheckFile = '20261224_000046_driver_manual_checks.sql';
  // Alters a table from migration 42, so it stays pending whenever that one does.
  const pinFile = '20261227_000050_customer_pin_only.sql';
  const financeFiles = [
    '20261221_000033_seller_partial_hold.sql',
    '20261221_000034_structured_customer_claims.sql',
    '20261221_000035_manual_driver_payouts.sql',
    '20261221_000036_v1_financial_ledger.sql',
    '20261221_000037_driver_offboarding.sql',
    '20261221_000038_statement_cancel_commission_reversal.sql',
    '20261221_000039_recovery_financial_allocation.sql',
  ];
  it.each([
    {label:'existing anish (through 32)', pending:[pushFile,...financeFiles,indexFile,customerFile,onboardingFile,audienceFile,activationFile,manualCheckFile,pinFile]},
    {label:'finance-only review (through 39)', pending:[pushFile,indexFile,customerFile,onboardingFile,audienceFile,activationFile,manualCheckFile,pinFile]},
    {label:'all except index 41', pending:[indexFile,customerFile,onboardingFile,audienceFile,activationFile,manualCheckFile,pinFile]},
    {label:'combined schema through 41', pending:[customerFile,onboardingFile,audienceFile,activationFile,manualCheckFile,pinFile]},
  ])('upgrades $label without changing existing device sessions', async ({pending}) => {
    db = await createScratchDatabase(false);
    const olderDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nijo-integration-upgrade-'));
    try {
      for(const file of await fs.readdir(MIGRATIONS_DIR)) {
        if(file.endsWith('.sql') && !pending.includes(file)) {
          await fs.copyFile(path.join(MIGRATIONS_DIR,file),path.join(olderDir,file));
        }
      }
      await runMigrations(db.pool,olderDir);
      const user = await db.pool.query<{id:string}>(
        "INSERT INTO users(phone) VALUES ('+919900000141') RETURNING id",
      );
      const session = await db.pool.query<{id:string}>(
        "INSERT INTO device_sessions(user_id,device_id_hash,refresh_hash,expires_at) VALUES ($1,'fixture-device','fixture-hash',now()+interval '1 day') RETURNING id",
        [user.rows[0]!.id],
      );
      const before = await db.pool.query('SELECT * FROM device_sessions WHERE id=$1',[session.rows[0]!.id]);
      const upgraded = await runMigrations(db.pool,MIGRATIONS_DIR);
      expect(upgraded.applied).toEqual(pending);
      const after = await db.pool.query('SELECT * FROM device_sessions WHERE id=$1',[session.rows[0]!.id]);
      // Migration 44 only adds the audience; an ordinary session stays otherwise untouched.
      expect(after.rows).toEqual(before.rows.map((row) => ({ ...row, audience: 'customer' })));
      expect((await runMigrations(db.pool,MIGRATIONS_DIR)).applied).toEqual([]);
      const idx = await db.pool.query("SELECT to_regclass('public.device_sessions_refresh_hash_idx')::text AS name");
      expect(idx.rows[0].name).toBe('device_sessions_refresh_hash_idx');
      const tables = await db.pool.query<{cnt:number}>("SELECT count(*)::int AS cnt FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations'");
      expect(tables.rows[0]?.cnt).toBe(80);
    } finally {
      await fs.rm(olderDir,{recursive:true,force:true});
    }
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
