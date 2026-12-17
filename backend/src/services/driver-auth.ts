import type { Pool } from 'pg';
import type { SettingsService } from './settings.js';
import {
  HttpError,
  RateLimitError,
  UnauthorizedError,
  UsePasswordLoginError,
} from '../errors.js';
import { generateOpaqueToken, hmacSha256Hex } from './crypto.js';
import {
  generateEmailToken,
  hashCredential,
  hashEmailToken,
  validatePassword,
  validatePin,
  verifyCredential,
  verifyDummyCredential,
} from './credentials.js';
import type { EmailPurpose, EmailSender } from './email.js';

interface LoginResult {
  token: string;
  expiresAt: string;
  user: { id: string; phone: string; fullName: string | null };
}

interface PhoneFailureState {
  failures: number;
  lockedUntilMs: number | null;
}

const MAX_TRACKED_PHONES = 10_000;

export class EmailDeliveryError extends Error {
  constructor(cause: unknown) {
    super('Email delivery failed', { cause });
    this.name = 'EmailDeliveryError';
  }
}

const GENERIC_EMAIL_RESPONSE = {
  message: 'If the email is registered, instructions will be sent.',
};

export class DriverAuthService {
  private readonly unknownPhoneFailures = new Map<string, PhoneFailureState>();

  constructor(
    private readonly pool: Pool,
    private readonly settings: SettingsService,
    private readonly emailSender: EmailSender,
    private readonly authTokenPepper: string,
    private readonly appBaseUrl: string,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  async registerDriver(input: {
    userId: string;
    fullName: string;
    email: string;
    password: string;
    vehicleType: 'tum_tum' | 'bike' | 'scooty' | 'cycle';
  }): Promise<{ ok: true }> {
    const minLength = await this.settings.getPositiveIntSetting('auth.password_min_length');
    const client = await this.pool.connect();
    const normalizedEmail = input.email.trim().toLowerCase();
    const now = new Date(this.nowFn());
    const token = generateEmailToken();

    try {
      await client.query('BEGIN');
      const userRes = await client.query<{
        phone: string;
        phone_verified_at: Date | null;
        is_active: boolean;
        deleted_at: Date | null;
      }>(
        `SELECT "phone", "phone_verified_at", "is_active", "deleted_at"
         FROM "users" WHERE "id" = $1 FOR UPDATE`,
        [input.userId],
      );
      const user = userRes.rows[0];
      if (!user || !user.is_active || user.deleted_at !== null || user.phone_verified_at === null) {
        throw new UnauthorizedError('Driver registration requires an active verified phone');
      }

      validatePassword(input.password, user.phone, minLength);

      const emailHolderRes = await client.query<{
        id: string;
        email_verified_at: Date | null;
      }>(
        `SELECT "id", "email_verified_at"
         FROM "users" WHERE lower("email") = $1
         FOR UPDATE`,
        [normalizedEmail],
      );
      const emailHolder = emailHolderRes.rows[0];
      if (emailHolder && emailHolder.email_verified_at !== null) {
        await client.query('ROLLBACK');
        return { ok: true };
      }
      if (emailHolder) {
        await client.query(
          `UPDATE "users"
           SET "email" = NULL, "password_hash" = NULL, "email_verified_at" = NULL
           WHERE "id" = $1 AND "email_verified_at" IS NULL`,
          [emailHolder.id],
        );
      }

      const profileRes = await client.query(
        'SELECT 1 FROM "driver_profiles" WHERE "user_id" = $1',
        [input.userId],
      );
      if (profileRes.rowCount) {
        throw new HttpError(409, 'Driver profile already exists');
      }

      const vehicleRes = await client.query<{ default_bag_units: number }>(
        'SELECT "default_bag_units" FROM "vehicle_config" WHERE "vehicle_type" = $1',
        [input.vehicleType],
      );
      const vehicle = vehicleRes.rows[0];
      if (!vehicle) {
        throw new Error(`Missing vehicle configuration for "${input.vehicleType}"`);
      }

      const [passwordHash, tokenMinutes] = await Promise.all([
        hashCredential(input.password),
        this.settings.getPositiveIntSetting('auth.email_token_minutes'),
      ]);
      const emailTokenHash = hashEmailToken(this.authTokenPepper, token);

      await client.query(
        `UPDATE "users"
         SET "email" = $2, "email_verified_at" = NULL, "full_name" = $3, "password_hash" = $4, "password_set_at" = $5
         WHERE "id" = $1`,
        [input.userId, normalizedEmail, input.fullName.trim(), passwordHash, now],
      );
      await client.query(
        `INSERT INTO "driver_profiles" ("user_id", "vehicle_type", "bag_capacity_units", "status")
         VALUES ($1, $2, $3, 'pending')`,
        [input.userId, input.vehicleType, vehicle.default_bag_units],
      );
      await client.query(
        `INSERT INTO "email_tokens" ("user_id", "email", "purpose", "token_hash", "created_at", "expires_at")
         VALUES ($1, $2, 'verify_email', $3, $4, $5)`,
        [input.userId, normalizedEmail, emailTokenHash, now, new Date(now.getTime() + tokenMinutes * 60_000)],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (isUniqueEmailViolation(err)) {
        return { ok: true };
      }
      throw err;
    } finally {
      client.release();
    }

    await this.sendEmail(normalizedEmail, 'verify_email', token);
    return { ok: true };
  }

  async verifyEmail(token: string): Promise<{ ok: true }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const tokenRes = await client.query<{
        id: string;
        user_id: string;
        email: string;
        expires_at: Date;
      }>(
        `SELECT "id", "user_id", "email", "expires_at"
         FROM "email_tokens"
         WHERE "token_hash" = $1 AND "purpose" = 'verify_email' AND "consumed_at" IS NULL
         FOR UPDATE`,
        [hashEmailToken(this.authTokenPepper, token)],
      );
      const emailToken = tokenRes.rows[0];
      if (!emailToken) {
        throw new UnauthorizedError('Invalid email verification token');
      }
      if (new Date(emailToken.expires_at).getTime() <= this.nowFn()) {
        await client.query(
          'UPDATE "email_tokens" SET "consumed_at" = $1 WHERE "id" = $2',
          [new Date(this.nowFn()), emailToken.id],
        );
        await client.query('COMMIT');
        throw new UnauthorizedError('Email verification token expired');
      }

      const userRes = await client.query(
        `UPDATE "users" SET "email_verified_at" = $1
         WHERE "id" = $2 AND lower("email") = lower($3)`,
        [new Date(this.nowFn()), emailToken.user_id, emailToken.email],
      );
      if (!userRes.rowCount) {
        throw new UnauthorizedError('Email verification token no longer applies');
      }
      await client.query(
        'UPDATE "email_tokens" SET "consumed_at" = $1 WHERE "id" = $2',
        [new Date(this.nowFn()), emailToken.id],
      );
      await client.query('COMMIT');
      return { ok: true };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async loginWithPassword(input: {
    phone: string;
    password: string;
    deviceId: string;
  }): Promise<LoginResult> {
    const [maxFailures, lockMinutes, sessionDays] = await Promise.all([
      this.settings.getPositiveIntSetting('auth.max_failed_logins'),
      this.settings.getPositiveIntSetting('auth.lock_minutes'),
      this.settings.getPositiveIntSetting('session.days'),
    ]);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const userRes = await client.query<{
        id: string;
        phone: string;
        full_name: string | null;
        password_hash: string | null;
        failed_login_count: number;
        locked_until: Date | null;
        is_active: boolean;
        deleted_at: Date | null;
        has_driver: boolean;
      }>(
        `SELECT u."id", u."phone", u."full_name", u."password_hash",
                u."failed_login_count", u."locked_until", u."is_active", u."deleted_at",
                EXISTS (
                  SELECT 1 FROM "driver_profiles" dp
                  WHERE dp."user_id" = u."id" AND dp."status" IN ('pending', 'approved')
                ) AS "has_driver"
         FROM "users" u WHERE u."phone" = $1 FOR UPDATE`,
        [input.phone],
      );
      const user = userRes.rows[0];
      if (!user || !user.is_active || user.deleted_at !== null || !user.has_driver) {
        await verifyDummyCredential(input.password);
        await client.query('ROLLBACK');
        return this.failUnknownPhone(input.phone, maxFailures, lockMinutes, false);
      }

      this.unknownPhoneFailures.delete(this.phoneFailureKey(input.phone));
      const nowMs = this.nowFn();
      if (user.locked_until && new Date(user.locked_until).getTime() > nowMs) {
        throw new RateLimitError(Math.ceil((new Date(user.locked_until).getTime() - nowMs) / 1000));
      }
      if (user.locked_until) {
        await client.query(
          'UPDATE "users" SET "failed_login_count" = 0, "locked_until" = NULL WHERE "id" = $1',
          [user.id],
        );
      }

      const valid = user.password_hash
        ? await verifyCredential(user.password_hash, input.password)
        : (await verifyDummyCredential(input.password), false);
      if (!valid) {
        const lockedAt = new Date(nowMs + lockMinutes * 60_000);
        const failureRes = await client.query<{ failed_login_count: number }>(
          `UPDATE "users"
           SET "failed_login_count" = "failed_login_count" + 1,
               "locked_until" = CASE WHEN "failed_login_count" + 1 >= $2 THEN $3::timestamptz ELSE NULL END
           WHERE "id" = $1
           RETURNING "failed_login_count"`,
          [user.id, maxFailures, lockedAt],
        );
        await client.query('COMMIT');
        if ((failureRes.rows[0]?.failed_login_count ?? 0) >= maxFailures) {
          throw new RateLimitError(lockMinutes * 60);
        }
        throw new UnauthorizedError('Invalid phone or password');
      }

      const now = new Date(nowMs);
      const sessionExpiresAt = new Date(nowMs + sessionDays * 86_400_000);
      const token = generateOpaqueToken();
      const refreshHash = hmacSha256Hex(this.authTokenPepper, token);
      const deviceHash = hmacSha256Hex(this.authTokenPepper, input.deviceId);
      await client.query(
        `INSERT INTO "device_sessions"
           ("user_id", "device_id_hash", "refresh_hash", "last_seen_at", "expires_at",
            "revoked_at", "password_login_at", "pin_failed_count", "pin_locked_until")
         VALUES ($1, $2, $3, $4, $5, NULL, $4, 0, NULL)
         ON CONFLICT ("user_id", "device_id_hash") DO UPDATE
           SET "refresh_hash" = EXCLUDED."refresh_hash",
               "last_seen_at" = EXCLUDED."last_seen_at",
               "expires_at" = EXCLUDED."expires_at",
               "revoked_at" = NULL,
               "password_login_at" = EXCLUDED."password_login_at",
               "pin_failed_count" = 0,
               "pin_locked_until" = NULL`,
        [user.id, deviceHash, refreshHash, now, sessionExpiresAt],
      );
      await client.query(
        `UPDATE "users" SET "failed_login_count" = 0, "locked_until" = NULL WHERE "id" = $1`,
        [user.id],
      );
      await client.query('COMMIT');
      return {
        token,
        expiresAt: sessionExpiresAt.toISOString(),
        user: { id: user.id, phone: user.phone, fullName: user.full_name },
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async setPin(input: {
    userId: string;
    sessionId: string;
    password: string;
    pin: string;
  }): Promise<{ ok: true }> {
    const [minimum, maximum, maxFailures, lockMinutes] = await Promise.all([
      this.settings.getPositiveIntSetting('auth.pin_min_length'),
      this.settings.getPositiveIntSetting('auth.pin_max_length'),
      this.settings.getPositiveIntSetting('auth.max_failed_logins'),
      this.settings.getPositiveIntSetting('auth.lock_minutes'),
    ]);
    validatePin(input.pin, minimum, maximum);

    const nowMs = this.nowFn();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const userRes = await client.query<{
        password_hash: string | null;
        password_login_at: Date | null;
        failed_login_count: number;
        locked_until: Date | null;
      }>(
        `SELECT u."password_hash", u."failed_login_count", u."locked_until",
                ds."password_login_at"
         FROM "users" u
         JOIN "device_sessions" ds ON ds."user_id" = u."id"
         WHERE u."id" = $1 AND ds."id" = $2
           AND ds."revoked_at" IS NULL AND ds."expires_at" > $3
         FOR UPDATE OF u, ds`,
        [input.userId, input.sessionId, new Date(nowMs)],
      );
      const row = userRes.rows[0];
      if (!row || row.password_login_at === null || !row.password_hash) {
        throw new UnauthorizedError('Password login required on this device');
      }
      if (row.locked_until && new Date(row.locked_until).getTime() > nowMs) {
        throw new RateLimitError(
          Math.ceil((new Date(row.locked_until).getTime() - nowMs) / 1000),
        );
      }
      if (row.locked_until) {
        await client.query(
          `UPDATE "users" SET "failed_login_count" = 0, "locked_until" = NULL
           WHERE "id" = $1`,
          [input.userId],
        );
      }

      if (!(await verifyCredential(row.password_hash, input.password))) {
        const lockedAt = new Date(nowMs + lockMinutes * 60_000);
        const failures = await client.query<{ failed_login_count: number }>(
          `UPDATE "users"
           SET "failed_login_count" = "failed_login_count" + 1,
               "locked_until" = CASE
                 WHEN "failed_login_count" + 1 >= $2 THEN $3::timestamptz
                 ELSE NULL
               END
           WHERE "id" = $1
           RETURNING "failed_login_count"`,
          [input.userId, maxFailures, lockedAt],
        );
        await client.query('COMMIT');
        if ((failures.rows[0]?.failed_login_count ?? 0) >= maxFailures) {
          throw new RateLimitError(lockMinutes * 60);
        }
        throw new UnauthorizedError('Invalid password');
      }

      const pinHash = await hashCredential(input.pin);
      await client.query(
        `UPDATE "users"
         SET "pin_hash" = $2, "failed_login_count" = 0, "locked_until" = NULL
         WHERE "id" = $1`,
        [input.userId, pinHash],
      );
      await client.query('COMMIT');
      return { ok: true };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async loginWithPin(input: {
    phone: string;
    pin: string;
    deviceId: string;
  }): Promise<LoginResult> {
    const [maxFailures, lockMinutes, sessionDays] = await Promise.all([
      this.settings.getPositiveIntSetting('auth.max_failed_logins'),
      this.settings.getPositiveIntSetting('auth.lock_minutes'),
      this.settings.getPositiveIntSetting('session.days'),
    ]);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const userRes = await client.query<{
        id: string;
        phone: string;
        full_name: string | null;
        pin_hash: string | null;
        failed_login_count: number;
        locked_until: Date | null;
        is_active: boolean;
        deleted_at: Date | null;
        has_driver: boolean;
      }>(
        `SELECT u."id", u."phone", u."full_name", u."pin_hash",
                u."failed_login_count", u."locked_until", u."is_active", u."deleted_at",
                EXISTS (
                  SELECT 1 FROM "driver_profiles" dp
                  WHERE dp."user_id" = u."id" AND dp."status" IN ('pending', 'approved')
                ) AS "has_driver"
         FROM "users" u WHERE u."phone" = $1 FOR UPDATE`,
        [input.phone],
      );
      const user = userRes.rows[0];
      if (!user || !user.is_active || user.deleted_at !== null || !user.has_driver) {
        await verifyDummyCredential(input.pin);
        await client.query('ROLLBACK');
        return this.failUnknownPhone(input.phone, maxFailures, lockMinutes, true);
      }

      const nowMs = this.nowFn();
      if (user.locked_until && new Date(user.locked_until).getTime() > nowMs) {
        throw new RateLimitError(Math.ceil((new Date(user.locked_until).getTime() - nowMs) / 1000));
      }
      if (user.locked_until) {
        await client.query(
          'UPDATE "users" SET "failed_login_count" = 0, "locked_until" = NULL WHERE "id" = $1',
          [user.id],
        );
      }

      const deviceHash = hmacSha256Hex(this.authTokenPepper, input.deviceId);
      const sessionRes = await client.query<{
        id: string;
        password_login_at: Date | null;
        pin_failed_count: number;
        pin_locked_until: Date | null;
        expires_at: Date;
        revoked_at: Date | null;
      }>(
        `SELECT "id", "password_login_at", "pin_failed_count", "pin_locked_until",
                "expires_at", "revoked_at"
         FROM "device_sessions"
         WHERE "user_id" = $1 AND "device_id_hash" = $2
         FOR UPDATE`,
        [user.id, deviceHash],
      );
      const device = sessionRes.rows[0];
      if (
        !device ||
        device.password_login_at === null ||
        device.revoked_at !== null ||
        new Date(device.expires_at).getTime() <= nowMs ||
        !user.pin_hash
      ) {
        await client.query('ROLLBACK');
        return this.failUnknownPhone(input.phone, maxFailures, lockMinutes, true);
      }
      if (device.pin_locked_until && new Date(device.pin_locked_until).getTime() > nowMs) {
        throw new RateLimitError(Math.ceil((new Date(device.pin_locked_until).getTime() - nowMs) / 1000));
      }

      const valid = await verifyCredential(user.pin_hash, input.pin);
      if (!valid) {
        const lockedAt = new Date(nowMs + lockMinutes * 60_000);
        const deviceFailureRes = await client.query<{ pin_failed_count: number }>(
          `UPDATE "device_sessions"
           SET "pin_failed_count" = "pin_failed_count" + 1,
               "pin_locked_until" = CASE WHEN "pin_failed_count" + 1 >= $2 THEN $3::timestamptz ELSE NULL END
           WHERE "id" = $1
           RETURNING "pin_failed_count"`,
          [device.id, maxFailures, lockedAt],
        );
        const userFailureRes = await client.query<{ failed_login_count: number }>(
          `UPDATE "users"
           SET "failed_login_count" = "failed_login_count" + 1,
               "locked_until" = CASE WHEN "failed_login_count" + 1 >= $2 THEN $3::timestamptz ELSE NULL END
           WHERE "id" = $1
           RETURNING "failed_login_count"`,
          [user.id, maxFailures, lockedAt],
        );
        await client.query('COMMIT');
        if (
          (deviceFailureRes.rows[0]?.pin_failed_count ?? 0) >= maxFailures ||
          (userFailureRes.rows[0]?.failed_login_count ?? 0) >= maxFailures
        ) {
          throw new RateLimitError(lockMinutes * 60);
        }
        throw new UnauthorizedError('Invalid phone or PIN');
      }

      const now = new Date(nowMs);
      const sessionExpiresAt = new Date(nowMs + sessionDays * 86_400_000);
      const token = generateOpaqueToken();
      const refreshHash = hmacSha256Hex(this.authTokenPepper, token);
      await client.query(
        `UPDATE "device_sessions"
         SET "refresh_hash" = $2, "last_seen_at" = $3, "expires_at" = $4,
             "revoked_at" = NULL, "pin_failed_count" = 0, "pin_locked_until" = NULL
         WHERE "id" = $1`,
        [device.id, refreshHash, now, sessionExpiresAt],
      );
      await client.query(
        `UPDATE "users" SET "failed_login_count" = 0, "locked_until" = NULL WHERE "id" = $1`,
        [user.id],
      );
      await client.query('COMMIT');
      this.unknownPhoneFailures.delete(this.phoneFailureKey(input.phone));
      return {
        token,
        expiresAt: sessionExpiresAt.toISOString(),
        user: { id: user.id, phone: user.phone, fullName: user.full_name },
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async requestPasswordReset(email: string): Promise<typeof GENERIC_EMAIL_RESPONSE> {
    const [maxPerHour, tokenMinutes] = await Promise.all([
      this.settings.getPositiveIntSetting('auth.reset_emails_per_hour'),
      this.settings.getPositiveIntSetting('auth.reset_token_minutes'),
    ]);
    const client = await this.pool.connect();
    const normalizedEmail = email.trim().toLowerCase();
    const nowMs = this.nowFn();
    let user: { id: string; email: string } | undefined;
    let token: string | undefined;

    try {
      await client.query('BEGIN');
      const userRes = await client.query<{ id: string; email: string }>(
        `SELECT u."id", u."email"
         FROM "users" u
         JOIN "driver_profiles" dp ON dp."user_id" = u."id"
         WHERE lower(u."email") = $1 AND u."is_active" = true AND u."deleted_at" IS NULL
         FOR UPDATE OF u`,
        [normalizedEmail],
      );
      user = userRes.rows[0];
      if (!user || !user.email) {
        await client.query('COMMIT');
        return GENERIC_EMAIL_RESPONSE;
      }

      const countRes = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS "count" FROM "email_tokens"
         WHERE "user_id" = $1 AND "purpose" = 'reset_password'
           AND "created_at" > $2`,
        [user.id, new Date(nowMs - 3_600_000)],
      );
      if ((countRes.rows[0]?.count ?? 0) >= maxPerHour) {
        await client.query('COMMIT');
        return GENERIC_EMAIL_RESPONSE;
      }

      token = generateEmailToken();
      await client.query(
        `INSERT INTO "email_tokens" ("user_id", "email", "purpose", "token_hash", "created_at", "expires_at")
         VALUES ($1, $2, 'reset_password', $3, $4, $5)`,
        [
          user.id,
          user.email,
          hashEmailToken(this.authTokenPepper, token),
          new Date(nowMs),
          new Date(nowMs + tokenMinutes * 60_000),
        ],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    if (user && token) {
      await this.sendEmail(user.email, 'reset_password', token);
    }
    return GENERIC_EMAIL_RESPONSE;
  }

  async resetPassword(token: string, newPassword: string): Promise<{ ok: true }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const tokenRes = await client.query<{
        id: string;
        user_id: string;
        email: string;
        expires_at: Date;
      }>(
        `SELECT "id", "user_id", "email", "expires_at"
         FROM "email_tokens"
         WHERE "token_hash" = $1 AND "purpose" = 'reset_password' AND "consumed_at" IS NULL
         FOR UPDATE`,
        [hashEmailToken(this.authTokenPepper, token)],
      );
      const emailToken = tokenRes.rows[0];
      if (!emailToken || new Date(emailToken.expires_at).getTime() <= this.nowFn()) {
        throw new UnauthorizedError('Invalid or expired password reset token');
      }

      const userRes = await client.query<{
        phone: string;
        email: string;
        is_active: boolean;
        deleted_at: Date | null;
      }>(
        `SELECT "phone", "email", "is_active", "deleted_at"
         FROM "users" WHERE "id" = $1 FOR UPDATE`,
        [emailToken.user_id],
      );
      const user = userRes.rows[0];
      if (
        !user ||
        !user.is_active ||
        user.deleted_at !== null ||
        user.email?.toLowerCase() !== emailToken.email.toLowerCase()
      ) {
        throw new UnauthorizedError('Password reset token no longer applies');
      }

      const minimum = await this.settings.getPositiveIntSetting('auth.password_min_length');
      validatePassword(newPassword, user.phone, minimum);
      const passwordHash = await hashCredential(newPassword);
      const now = new Date(this.nowFn());
      await client.query(
        `UPDATE "users"
         SET "password_hash" = $2, "password_set_at" = $3, "pin_hash" = NULL,
             "failed_login_count" = 0, "locked_until" = NULL
         WHERE "id" = $1`,
        [emailToken.user_id, passwordHash, now],
      );
      await client.query(
        `UPDATE "device_sessions"
         SET "revoked_at" = $2, "pin_failed_count" = 0, "pin_locked_until" = NULL
         WHERE "user_id" = $1`,
        [emailToken.user_id, now],
      );
      await client.query(
        'UPDATE "email_tokens" SET "consumed_at" = $2 WHERE "id" = $1',
        [emailToken.id, now],
      );
      await client.query('COMMIT');
      return { ok: true };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private failUnknownPhone(
    phone: string,
    maxFailures: number,
    lockMinutes: number,
    isPinLogin: boolean,
  ): never {
    const key = this.phoneFailureKey(phone);
    const nowMs = this.nowFn();
    const isNewEntry = !this.unknownPhoneFailures.has(key);
    if (isNewEntry) {
      for (const [trackedKey, trackedState] of this.unknownPhoneFailures) {
        if (
          trackedState.lockedUntilMs !== null &&
          trackedState.lockedUntilMs <= nowMs
        ) {
          this.unknownPhoneFailures.delete(trackedKey);
        }
      }
      while (this.unknownPhoneFailures.size >= MAX_TRACKED_PHONES) {
        const oldestKey = this.unknownPhoneFailures.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        this.unknownPhoneFailures.delete(oldestKey);
      }
    }
    let state = this.unknownPhoneFailures.get(key);
    if (state?.lockedUntilMs && state.lockedUntilMs > nowMs) {
      throw new RateLimitError(Math.ceil((state.lockedUntilMs - nowMs) / 1000));
    }
    if (!state || (state.lockedUntilMs !== null && state.lockedUntilMs <= nowMs)) {
      state = { failures: 0, lockedUntilMs: null };
      this.unknownPhoneFailures.set(key, state);
    }
    state.failures += 1;
    if (state.failures >= maxFailures) {
      state.lockedUntilMs = nowMs + lockMinutes * 60_000;
      throw new RateLimitError(lockMinutes * 60);
    }
    if (isPinLogin) {
      throw new UsePasswordLoginError();
    }
    throw new UnauthorizedError('Invalid phone or password');
  }

  private phoneFailureKey(phone: string): string {
    return hmacSha256Hex(this.authTokenPepper, `driver_login_phone:${phone}`);
  }

  private async sendEmail(to: string, purpose: EmailPurpose, token: string): Promise<void> {
    const path = purpose === 'verify_email'
      ? '/driver/email/verify'
      : '/driver/password/reset';
    const link = `${this.appBaseUrl.replace(/\/+$/, '')}${path}?token=${encodeURIComponent(token)}`;
    try {
      await this.emailSender.sendEmail(to, purpose, link);
    } catch (err) {
      throw new EmailDeliveryError(err);
    }
  }
}

function isUniqueEmailViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    err.code === '23505' &&
    'constraint' in err &&
    err.constraint === 'users_email_uq'
  );
}
