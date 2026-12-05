import fs from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import {
  deliveryFeePaise,
  gstPaise,
  platformFeePaise,
} from '../src/pricing/fees.js';
import type { DeliveryMode } from '../src/pricing/rules.js';
import { parsePricingRules } from '../src/pricing/rules.js';
import {
  createScratchDatabase,
  FEE_TESTS_SQL_PATH,
  type ScratchDatabase,
} from './helpers/db.js';

describe('pricing SQL reference cross-check (real Postgres)', () => {
  let db: ScratchDatabase | undefined;

  afterEach(async () => {
    if (db) {
      await db.cleanup();
      db = undefined;
    }
  });

  it('matches SQL delivery, platform, and GST functions across the required grid', async () => {
    db = await createScratchDatabase(true);
    const referenceSql = await fs.readFile(FEE_TESTS_SQL_PATH, 'utf8');
    const firstTest = referenceSql.indexOf('-- ---------- Test 1: delivery fee table ----------');
    expect(firstTest).toBeGreaterThan(0);
    await db.pool.query(referenceSql.slice(0, firstTest));

    const ruleResult = await db.pool.query<{ rules: unknown }>(
      'SELECT "rules" FROM "pricing_rules" WHERE "is_active" = true',
    );
    const rules = parsePricingRules(ruleResult.rows[0]!.rules);
    const distances = new Set<number>();
    for (let distance = 0; distance <= 8000; distance += 10) {
      distances.add(distance);
    }
    for (const distance of [
      1, 749, 750, 751, 1249, 1250, 1251, 1999, 2000, 2001, 1770,
    ]) {
      distances.add(distance);
    }

    const modes: DeliveryMode[] = ['window', 'on_demand'];
    const cases = [...modes].flatMap((mode) =>
      [true, false].flatMap((town) =>
        [...distances].map((distance) => ({ mode, town, distance })),
      ),
    );
    const sqlFees = await db.pool.query<{
      mode: DeliveryMode;
      town: boolean;
      distance_m: number;
      fee_paise: string;
    }>(
      `WITH inputs AS (
         SELECT * FROM unnest($1::text[], $2::integer[], $3::boolean[])
           AS values_in(mode, distance_m, town)
       )
       SELECT i.mode, i.town, i.distance_m,
              nm_delivery_fee_paise(r.rules, i.mode, i.distance_m, i.town)::text AS fee_paise
       FROM inputs i CROSS JOIN (
         SELECT "rules" FROM "pricing_rules" WHERE "is_active" = true
       ) r`,
      [
        cases.map((item) => item.mode),
        cases.map((item) => item.distance),
        cases.map((item) => item.town),
      ],
    );
    expect(sqlFees.rows).toHaveLength(cases.length);
    for (const row of sqlFees.rows) {
      expect(Number(row.fee_paise)).toBe(
        deliveryFeePaise(rules, row.mode, row.distance_m, row.town),
      );
    }

    const baskets = [0, 29999, 30000, 90000, 95000, 400000, 500000];
    const sqlPlatform = await db.pool.query<{ basket: string; fee: string }>(
      `SELECT basket::text AS basket,
              nm_platform_fee_paise(r.rules, basket)::text AS fee
       FROM unnest($1::bigint[]) AS basket
       CROSS JOIN (SELECT "rules" FROM "pricing_rules" WHERE "is_active" = true) r`,
      [baskets],
    );
    expect(sqlPlatform.rows).toHaveLength(baskets.length);
    for (const row of sqlPlatform.rows) {
      expect(Number(row.fee)).toBe(
        platformFeePaise(rules, Number(row.basket)),
      );
    }
    const sqlGst = await db.pool.query<{ gst: string }>(
      `SELECT nm_gst_paise("rules", 900, 2000)::text AS gst
       FROM "pricing_rules" WHERE "is_active" = true`,
    );
    expect(Number(sqlGst.rows[0]!.gst)).toBe(gstPaise(rules, 900, 2000));
    expect(Number(sqlGst.rows[0]!.gst)).toBe(522);
  });
});
