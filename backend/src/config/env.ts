import 'dotenv/config';
import { z } from 'zod';

const booleanFromEnv = z.preprocess((val) => {
  if (val === undefined || val === '') {
    return undefined;
  }
  if (typeof val === 'boolean') {
    return val;
  }
  if (typeof val === 'string') {
    const normalized = val.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'false' || normalized === '0') {
      return false;
    }
  }
  return val;
}, z.boolean().default(false));

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().min(1).default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  APP_BASE_URL: z.string().default(''),
  TRUST_PROXY: booleanFromEnv,
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  OTP_PEPPER: z.string().min(16, 'OTP_PEPPER must be at least 16 characters'),
  AUTH_TOKEN_PEPPER: z
    .string()
    .min(16, 'AUTH_TOKEN_PEPPER must be at least 16 characters'),
  ADMIN_TOTP_KEY: z.preprocess(v => v === "" ? undefined : v, z.string().regex(/^[a-fA-F0-9]{64}$/).optional()),
  GOOGLE_ROUTES_API_KEY: z.string().trim().optional(),
  SMS_PROVIDER: z.enum(['mock']).default('mock'),
  // Staging only. Mock SMS and email are the only senders today, so production refuses to start without this.
  ALLOW_MOCK_MESSAGING: booleanFromEnv,
  PAYMENT_PROVIDER: z.enum(['', 'mock', 'off', 'cashfree_sandbox']).default(''),
  CASHFREE_CLIENT_ID: z.string().trim().optional(),
  CASHFREE_CLIENT_SECRET: z.string().trim().optional(),
  // Used only for the local mock.
  PAYMENT_WEBHOOK_SECRET: z.preprocess(
    (val) => (val === '' ? undefined : val),
    z.string().min(16, 'PAYMENT_WEBHOOK_SECRET must be at least 16 characters').optional(),
  ),
});

export type AppEnv = z.infer<typeof envSchema>;

/**
 * Parse and validate runtime environment variables from process.env.
 * Throws without logging secret values if required variables are missing.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.SMS_PROVIDER === 'mock' && !parsed.data.ALLOW_MOCK_MESSAGING) {
    throw new Error(
      'Invalid environment configuration: production needs a real SMS and email provider. ' +
        'Set ALLOW_MOCK_MESSAGING=true only on a private staging server.',
    );
  }
  return parsed.data;
}
