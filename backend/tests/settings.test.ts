import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SettingsService } from '../src/services/settings.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

describe('SettingsService (real Postgres)', () => {
  let db: ScratchDatabase;

  beforeEach(async () => {
    db = await createScratchDatabase(true);
  });

  afterEach(async () => {
    await db.cleanup();
  });

  it('caches pricing_rules and settings for 60 seconds and refreshes on reload()', async () => {
    let nowMs = 1_700_000_000_000;
    const service = new SettingsService(db.pool, () => nowMs);

    const rules = await service.getPricingRules();
    expect(rules.version).toBe(1);
    expect(rules.rules.gst_bp).toBe(1800);
    expect(await service.getPositiveIntSetting('otp.expiry_seconds')).toBe(300);

    // Update DB value directly
    await db.pool.query(
      `UPDATE "settings" SET "value" = '420'::jsonb WHERE "key" = 'otp.expiry_seconds'`,
    );

    // Within 60s cache TTL, cached value is still returned
    nowMs += 59_000;
    expect(await service.getPositiveIntSetting('otp.expiry_seconds')).toBe(300);

    // Explicit reload immediately sees the new DB value
    await service.reload();
    expect(await service.getPositiveIntSetting('otp.expiry_seconds')).toBe(420);

    // Update again and advance past 60s cache TTL -> auto-refreshes
    await db.pool.query(
      `UPDATE "settings" SET "value" = '600'::jsonb WHERE "key" = 'otp.expiry_seconds'`,
    );
    nowMs += 61_000;
    expect(await service.getPositiveIntSetting('otp.expiry_seconds')).toBe(600);
  });
});
