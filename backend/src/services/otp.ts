import type { Pool } from 'pg';
import { HttpError, RateLimitError, UnauthorizedError } from '../errors.js';
import {
  generateNumericOtp,
  generateOpaqueToken,
  hmacSha256Hex,
  safeEqualHex,
} from './crypto.js';
import type { SettingsService } from './settings.js';
import type { SmsSender } from './sms.js';

export type OtpPurpose = 'signup' | 'new_device' | 'driver_register';

export interface RequestOtpInput {
  phone: string;
  purpose: OtpPurpose;
}

export interface RequestOtpResult {
  expiresInSeconds: number;
  resendAfterSeconds: number;
  codeDigits: number;
}

export interface VerifyOtpInput {
  phone: string;
  purpose: OtpPurpose;
  code: string;
  deviceId: string;
  fullName?: string | undefined;
}

export interface VerifyOtpResult {
  token: string;
  expiresAt: string;
  user: {
    id: string;
    phone: string;
    fullName: string | null;
  };
}

export class OtpService {
  constructor(
    private readonly pool: Pool,
    private readonly settings: SettingsService,
    private readonly smsSender: SmsSender,
    private readonly otpPepper: string,
    private readonly authTokenPepper: string,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  async requestOtp(input: RequestOtpInput): Promise<RequestOtpResult> {
    const policy = await this.settings.getOtpPolicy();
    const { digits, expirySeconds, resendSeconds, maxRequestsPerHour: maxPerHour } = policy;

    const nowMs = this.nowFn();
    const nowDate = new Date(nowMs);
    const hourAgo = new Date(nowMs - 3_600_000);
    const resendCutoff = new Date(nowMs - resendSeconds * 1000);
    const expiresAt = new Date(nowMs + expirySeconds * 1000);

    const code = generateNumericOtp(digits);
    const codeHash = hmacSha256Hex(
      this.otpPepper,
      `${input.phone}:${input.purpose}:${code}`,
    );

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize concurrent OTP requests for the same phone number.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [input.phone]);

      const hourlyRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS "cnt"
         FROM "otp_challenges"
         WHERE "phone" = $1 AND "sent_at" > $2`,
        [input.phone, hourAgo],
      );
      const hourlyCount = hourlyRes.rows[0]?.cnt ?? 0;
      if (hourlyCount >= maxPerHour) {
        throw new RateLimitError(3600, 'Hourly OTP request limit reached');
      }

      const recentRes = await client.query<{ sent_at: Date }>(
        `SELECT "sent_at"
         FROM "otp_challenges"
         WHERE "phone" = $1 AND "sent_at" > $2
         ORDER BY "sent_at" DESC
         LIMIT 1`,
        [input.phone, resendCutoff],
      );
      const recent = recentRes.rows[0];
      if (recent) {
        const elapsedSec = (nowMs - new Date(recent.sent_at).getTime()) / 1000;
        const waitSec = Math.max(1, Math.ceil(resendSeconds - elapsedSec));
        throw new RateLimitError(waitSec, 'Please wait before requesting another OTP');
      }

      await client.query(
        `INSERT INTO "otp_challenges" ("phone", "purpose", "code_hash", "sent_at", "expires_at")
         VALUES ($1, $2, $3, $4, $5)`,
        [input.phone, input.purpose, codeHash, nowDate, expiresAt],
      );

      await this.smsSender.sendOtp(input.phone, code);
      await client.query('COMMIT');

      return {
        expiresInSeconds: expirySeconds,
        resendAfterSeconds: resendSeconds,
        codeDigits: digits,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async verifyOtp(input: VerifyOtpInput): Promise<VerifyOtpResult> {
    const { maxAttempts, sessionDays } = await this.settings.getOtpPolicy();

    const nowMs = this.nowFn();
    const nowDate = new Date(nowMs);
    const candidateHash = hmacSha256Hex(
      this.otpPepper,
      `${input.phone}:${input.purpose}:${input.code}`,
    );

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const challengeRes = await client.query<{
        id: string;
        code_hash: string;
        attempts: number;
        expires_at: Date;
      }>(
        `SELECT "id", "code_hash", "attempts", "expires_at"
         FROM "otp_challenges"
         WHERE "phone" = $1
           AND "purpose" = $2
           AND "consumed_at" IS NULL
         ORDER BY "sent_at" DESC
         LIMIT 1
         FOR UPDATE`,
        [input.phone, input.purpose],
      );

      const challenge = challengeRes.rows[0];
      if (!challenge) {
        throw new UnauthorizedError('No active OTP challenge');
      }

      if (new Date(challenge.expires_at).getTime() <= nowMs) {
        throw new UnauthorizedError('OTP challenge expired');
      }

      if (challenge.attempts >= maxAttempts) {
        throw new UnauthorizedError('OTP challenge max attempts exceeded');
      }

      const matches = safeEqualHex(candidateHash, challenge.code_hash);
      if (!matches) {
        await client.query(
          `UPDATE "otp_challenges"
           SET "attempts" = "attempts" + 1
           WHERE "id" = $1`,
          [challenge.id],
        );
        await client.query('COMMIT');
        throw new UnauthorizedError('OTP code mismatch');
      }

      await client.query(
        `UPDATE "otp_challenges"
         SET "consumed_at" = $1
         WHERE "id" = $2`,
        [nowDate, challenge.id],
      );

      const userRes = await client.query<{
        id: string;
        phone: string;
        full_name: string | null;
        is_active: boolean;
        deleted_at: Date | null;
      }>(
        `INSERT INTO "users" ("phone", "full_name", "phone_verified_at")
         VALUES ($1, $2, $3)
         ON CONFLICT ("phone") DO UPDATE
           SET "phone_verified_at" = COALESCE("users"."phone_verified_at", EXCLUDED."phone_verified_at"),
               "full_name" = COALESCE("users"."full_name", EXCLUDED."full_name")
         RETURNING "id", "phone", "full_name", "is_active", "deleted_at"`,
        [input.phone, input.fullName ?? null, nowDate],
      );

      const user = userRes.rows[0];
      if (!user || !user.is_active || user.deleted_at !== null) {
        throw new UnauthorizedError('User account inactive or deleted');
      }

      const sessionToken = generateOpaqueToken();
      const refreshHash = hmacSha256Hex(this.authTokenPepper, sessionToken);
      const deviceIdHash = hmacSha256Hex(this.authTokenPepper, input.deviceId);
      const sessionExpiresAt = new Date(nowMs + sessionDays * 86_400_000);

      await client.query(
        `INSERT INTO "device_sessions"
           ("user_id", "device_id_hash", "refresh_hash", "last_seen_at", "expires_at", "revoked_at")
         VALUES ($1, $2, $3, $4, $5, NULL)
         ON CONFLICT ("user_id", "device_id_hash") DO UPDATE
           SET "refresh_hash" = EXCLUDED."refresh_hash",
               "last_seen_at" = EXCLUDED."last_seen_at",
               "expires_at" = EXCLUDED."expires_at",
               "revoked_at" = NULL, "password_login_at" = NULL`,
        [user.id, deviceIdHash, refreshHash, nowDate, sessionExpiresAt],
      );

      await client.query('COMMIT');

      return {
        token: sessionToken,
        expiresAt: sessionExpiresAt.toISOString(),
        user: {
          id: user.id,
          phone: user.phone,
          fullName: user.full_name,
        },
      };
    } catch (err) {
      if (!(err instanceof UnauthorizedError) && !(err instanceof HttpError)) {
        await client.query('ROLLBACK').catch(() => undefined);
      } else if (err instanceof UnauthorizedError && err.message === 'OTP code mismatch') {
        // Attempt counter was intentionally committed above.
      } else {
        await client.query('ROLLBACK').catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
