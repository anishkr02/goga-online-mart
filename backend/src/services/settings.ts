import type { Pool } from 'pg';
import { z } from 'zod';

const deliveryRuleBandSchema = z.object({
  in_base_paise: z.number().int().nonnegative(),
  in_base_m: z.number().int().positive(),
  in_step_m: z.number().int().positive(),
  in_step_paise: z.number().int().nonnegative(),
  out_base_paise: z.number().int().nonnegative(),
  out_base_m: z.number().int().positive(),
  out_step_m: z.number().int().positive(),
  out_step_paise: z.number().int().nonnegative(),
});

const pricingRulesJsonSchema = z.object({
  window: deliveryRuleBandSchema,
  on_demand: deliveryRuleBandSchema,
  platform_fee: z.object({
    min_paise: z.number().int().nonnegative(),
    percent_bp: z.number().int().nonnegative(),
    cap_paise: z.number().int().nonnegative(),
  }),
  gst_bp: z.number().int().nonnegative(),
  driver_share_bp: z.number().int().min(0).max(10_000),
  extra_pickup_fee_paise: z.number().int().nonnegative(),
  reward: z.object({
    orders_needed: z.number().int().positive(),
    min_basket_paise: z.number().int().nonnegative(),
    max_per_30_days: z.number().int().nonnegative(),
    expiry_days: z.number().int().positive(),
    value_cap_paise: z.object({
      window: z.number().int().nonnegative(),
      on_demand: z.number().int().nonnegative(),
    }),
  }),
});

export type PricingRulesConfig = z.infer<typeof pricingRulesJsonSchema>;

export interface ActivePricingRules {
  version: number;
  effectiveFrom: Date;
  rules: PricingRulesConfig;
}

export interface SettingsSnapshot {
  pricingRules: ActivePricingRules;
  settings: ReadonlyMap<string, unknown>;
  loadedAt: number;
  expiresAt: number;
}

export interface OtpPolicySettings {
  digits: number;
  expirySeconds: number;
  resendSeconds: number;
  maxRequestsPerHour: number;
  maxAttempts: number;
  sessionDays: number;
}

export interface RateLimitPolicySettings {
  windowSeconds: number;
  maxAuthedRequests: number;
  maxUnauthedRequests: number;
}

const DEFAULT_CACHE_TTL_SECONDS = 60;

/**
 * Reads and caches the active `pricing_rules` row and `settings` table for 60 seconds.
 */
export class SettingsService {
  private snapshot: SettingsSnapshot | null = null;
  private inflight: Promise<SettingsSnapshot> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  async getSnapshot(): Promise<SettingsSnapshot> {
    const now = this.nowFn();
    if (this.snapshot && now < this.snapshot.expiresAt) {
      return this.snapshot;
    }
    return this.reload();
  }

  async reload(): Promise<SettingsSnapshot> {
    if (this.inflight) {
      return this.inflight;
    }
    this.inflight = this.fetchFromDb();
    try {
      const fresh = await this.inflight;
      this.snapshot = fresh;
      return fresh;
    } finally {
      this.inflight = null;
    }
  }

  async getPricingRules(): Promise<ActivePricingRules> {
    const snap = await this.getSnapshot();
    return snap.pricingRules;
  }

  async getSetting<T>(key: string, schema: z.ZodType<T>): Promise<T> {
    const snap = await this.getSnapshot();
    if (!snap.settings.has(key)) {
      throw new Error(`Missing required setting "${key}" in settings table`);
    }
    const raw = snap.settings.get(key);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Invalid setting "${key}": ${parsed.error.message}`);
    }
    return parsed.data;
  }

  async getPositiveIntSetting(key: string): Promise<number> {
    return this.getSetting(key, z.number().int().positive());
  }

  async getOptionalPositiveIntSetting(key: string, fallback: number): Promise<number> {
    const snap = await this.getSnapshot();
    if (!snap.settings.has(key)) {
      return fallback;
    }
    return z.number().int().positive().parse(snap.settings.get(key));
  }

  async getOtpPolicy(): Promise<OtpPolicySettings> {
    const [
      expirySeconds,
      resendSeconds,
      maxRequestsPerHour,
      digits,
      maxAttempts,
      sessionDays,
    ] = await Promise.all([
      this.getPositiveIntSetting('otp.expiry_seconds'),
      this.getPositiveIntSetting('otp.resend_seconds'),
      this.getPositiveIntSetting('otp.max_requests_per_hour'),
      this.getOptionalPositiveIntSetting('otp.code_digits', 6),
      this.getOptionalPositiveIntSetting('otp.max_attempts', 5),
      this.getOptionalPositiveIntSetting('session.days', 30),
    ]);

    return {
      digits,
      expirySeconds,
      resendSeconds,
      maxRequestsPerHour,
      maxAttempts,
      sessionDays,
    };
  }

  async getRateLimitPolicy(): Promise<RateLimitPolicySettings> {
    const [windowSeconds, maxAuthedRequests, maxUnauthedRequests] = await Promise.all([
      this.getOptionalPositiveIntSetting('rate_limit.window_seconds', 60),
      this.getOptionalPositiveIntSetting('rate_limit.max_requests', 120),
      this.getOptionalPositiveIntSetting('rate_limit.unauth_max_requests', 30),
    ]);

    return {
      windowSeconds,
      maxAuthedRequests,
      maxUnauthedRequests,
    };
  }

  private async fetchFromDb(): Promise<SettingsSnapshot> {
    const [rulesRes, settingsRes] = await Promise.all([
      this.pool.query<{
        version: number;
        effective_from: Date;
        rules: unknown;
      }>(
        'SELECT "version", "effective_from", "rules" FROM "pricing_rules" WHERE "is_active" = true LIMIT 1',
      ),
      this.pool.query<{ key: string; value: unknown }>(
        'SELECT "key", "value" FROM "settings"',
      ),
    ]);

    const ruleRow = rulesRes.rows[0];
    if (!ruleRow) {
      throw new Error('No active row found in pricing_rules');
    }

    const parsedRules = pricingRulesJsonSchema.parse(ruleRow.rules);
    const settingsMap = new Map<string, unknown>();
    for (const row of settingsRes.rows) {
      settingsMap.set(row.key, row.value);
    }

    const ttlRaw = settingsMap.get('settings.cache_ttl_seconds');
    const ttlSeconds =
      ttlRaw !== undefined
        ? z.number().int().positive().parse(ttlRaw)
        : DEFAULT_CACHE_TTL_SECONDS;
    const loadedAt = this.nowFn();

    return {
      pricingRules: {
        version: ruleRow.version,
        effectiveFrom: new Date(ruleRow.effective_from),
        rules: parsedRules,
      },
      settings: settingsMap,
      loadedAt,
      expiresAt: loadedAt + ttlSeconds * 1000,
    };
  }
}
