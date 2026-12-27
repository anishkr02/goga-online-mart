import type { Pool, PoolClient } from 'pg';
import { ForbiddenError, HttpError, RateLimitError } from '../errors.js';
import { passwordProblem, PASSWORD_MESSAGE } from '../security/password-policy.js';
import { generateOpaqueToken, hmacSha256Hex, safeEqualHex } from './crypto.js';
import { hashCredential } from './credentials.js';
import { transaction } from './dispatch.js';
import { newActivationCode, normalizeActivationCode } from './onboarding.js';

export type RecoveryScope = 'customer' | 'seller' | 'driver';
const CASE_MS = 24 * 3_600_000, TOKEN_MS = 30 * 60_000, HOUR = 3_600_000, MAX_ATTEMPTS = 5;
const conflict = (message: string) => new HttpError(409, message);
const badReset = () => new HttpError(400, 'Invalid or expired reset code.');

// The sign-in that each scope can reset. No row means the account cannot be recovered this way.
const CREDENTIAL: Record<RecoveryScope, string> = {
  customer: `SELECT coalesce(a.password_hash,a.pin_hash) AS hash FROM users u JOIN customer_auth_accounts a ON a.user_id=u.id
    WHERE u.id=$1 AND u.phone_verified_at IS NOT NULL`,
  seller: `SELECT c.password_hash AS hash FROM users u JOIN seller_credentials c ON c.user_id=u.id
    JOIN operator_role_grants g ON g.user_id=u.id AND g.role='seller' AND g.status='active' WHERE u.id=$1`,
  driver: `SELECT u.password_hash AS hash FROM users u
    JOIN operator_role_grants g ON g.user_id=u.id AND g.role='driver' AND g.status='active'
    WHERE u.id=$1 AND u.password_hash IS NOT NULL`,
};

interface Case {
  id: string; user_id: string; scope: RecoveryScope; phone: string; code_hash: string; credential_hash: string;
  status: string; attempts: number; expires_at: Date; verified_by: string | null; token_expires_at: Date | null;
}

export class AccountRecoveryService {
  // Single-instance limits, the same for known and unknown numbers.
  private readonly limits = new Map<string, { count: number; until: number }>();
  private hashing = 0;
  constructor(private readonly pool: Pool, private readonly pepper: string, private readonly clock: () => number,
    private readonly clearGuessLimits: (phone: string) => Promise<unknown>,
    private readonly hashCustomerPin?: (phone: string, pin: string) => Promise<string>) {}

  private now() { return new Date(this.clock()); }
  private digest(purpose: string, value: string) { return hmacSha256Hex(this.pepper, 'recovery-' + purpose + ':' + value); }
  private rate(key: string, max: number) {
    const now = this.clock(), digest = this.digest('rate', key);
    let b = this.limits.get(digest);
    if (!b || b.until <= now) {
      if (this.limits.size >= 10_000) {
        for (const [k, v] of this.limits) if (v.until <= now) this.limits.delete(k);
        if (this.limits.size >= 10_000) throw new RateLimitError(60);
      }
      b = { count: 0, until: now + HOUR };
      this.limits.set(digest, b);
    }
    if (b.count >= max) throw new RateLimitError(Math.ceil((b.until - now) / 1000));
    b.count++;
  }

  /** Changes when the password changes or the role is removed, which voids older cases. */
  private async credential(c: Pool | PoolClient, userId: string, scope: RecoveryScope) {
    const row = (await c.query<{ hash: string }>(
      CREDENTIAL[scope] + ' AND u.is_active AND u.deleted_at IS NULL', [userId])).rows[0];
    return row ? this.digest('credential', row.hash) : null;
  }

  private audit(c: PoolClient, actor: string | null, id: string, action: string, data: object) {
    return c.query('INSERT INTO audit_logs(actor_id,entity_type,entity_id,action,after_data) VALUES($1,$2,$3,$4,$5)',
      [actor, 'account_recovery', id, action, data]);
  }

  /** The answer never says whether the account exists. A case is stored only when it can be recovered. */
  async request(phone: string, scope: RecoveryScope, ip: string) {
    this.rate('ip:' + ip, 10);
    this.rate('phone:' + phone, 3);
    const code = newActivationCode(), now = this.now(), expires = new Date(this.clock() + CASE_MS);
    const user = (await this.pool.query<{ id: string }>('SELECT id FROM users WHERE phone=$1', [phone])).rows[0];
    const credential = user ? await this.credential(this.pool, user.id, scope) : null;
    if (user && credential) await this.pool.query(`INSERT INTO account_recovery_cases
      (user_id,scope,phone,code_hash,credential_hash,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [user.id, scope, phone, this.digest('code', normalizeActivationCode(code)), credential, now, expires]);
    return { code, expiresAt: expires.toISOString() };
  }

  async queue(limit: number, offset: number) {
    return (await this.pool.query(`SELECT r.id,r.scope,r.phone,u.full_name AS "fullName",r.status,r.attempts,
      r.created_at AS "createdAt",r.expires_at AS "expiresAt",r.verified_by AS "verifiedBy"
      FROM account_recovery_cases r JOIN users u ON u.id=r.user_id
      WHERE r.status IN ('pending','verified','authorized') AND r.expires_at>$1
      ORDER BY r.created_at,r.id LIMIT $2 OFFSET $3`, [this.now(), limit, offset])).rows;
  }

  // Lock order everywhere: user first, then case.
  private async locked(c: PoolClient, id: string) {
    const owner = (await c.query<{ user_id: string }>('SELECT user_id FROM account_recovery_cases WHERE id=$1', [id])).rows[0];
    if (!owner) throw new HttpError(404, 'Recovery case not found');
    await c.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [owner.user_id]);
    return (await c.query<Case>('SELECT * FROM account_recovery_cases WHERE id=$1 FOR UPDATE', [id])).rows[0]!;
  }

  private async usable(c: PoolClient, r: Case) {
    if (+r.expires_at <= this.clock() || await this.credential(c, r.user_id, r.scope) !== r.credential_hash)
      throw conflict('This case has expired or the account has changed.');
  }

  private notSelf(actor: string, r: Case) {
    if (actor === r.user_id) throw new ForbiddenError('You cannot recover your own account');
  }

  /** senderPhone and code are what the administrator sees in the real WhatsApp message. */
  async verify(actor: string, id: string, senderPhone: string, code: string) {
    const matched = await transaction(this.pool, async (c) => {
      const r = await this.locked(c, id);
      this.notSelf(actor, r);
      if (r.status !== 'pending') throw conflict('This case is not waiting for verification.');
      await this.usable(c, r);
      if (senderPhone !== r.phone || !safeEqualHex(r.code_hash, this.digest('code', normalizeActivationCode(code)))) {
        const closed = r.attempts + 1 >= MAX_ATTEMPTS;
        await c.query(`UPDATE account_recovery_cases SET attempts=attempts+1,status=$2,finished_at=$3 WHERE id=$1`,
          [id, closed ? 'closed' : 'pending', closed ? this.now() : null]);
        return false; // commit the attempt count
      }
      await c.query("UPDATE account_recovery_cases SET status='verified',verified_by=$2 WHERE id=$1", [id, actor]);
      await this.audit(c, actor, id, 'recovery.verified', { userId: r.user_id, scope: r.scope, method: 'whatsapp' });
      return true;
    });
    if (!matched) throw conflict('The sender or code does not match.');
    return { ok: true as const };
  }

  /** Returns the one-time reset code once. Calling again replaces it. */
  async authorize(actor: string, id: string) {
    const token = generateOpaqueToken(), expires = new Date(this.clock() + TOKEN_MS);
    await transaction(this.pool, async (c) => {
      const r = await this.locked(c, id);
      this.notSelf(actor, r);
      if (r.status !== 'verified' && r.status !== 'authorized') throw conflict('Verify the WhatsApp message first.');
      await this.usable(c, r);
      if (r.scope !== 'customer' && r.verified_by === actor)
        throw new ForbiddenError('A second administrator must approve a seller or driver reset');
      await this.refuseActiveTrip(c, r);
      await c.query(`UPDATE account_recovery_cases SET status='authorized',authorized_by=$2,token_hash=$3,
        token_expires_at=$4 WHERE id=$1`, [id, actor, this.digest('token', token), expires]);
      await c.query(`UPDATE account_recovery_cases SET status='closed',finished_at=$4,token_hash=NULL
        WHERE user_id=$1 AND scope=$2 AND id<>$3 AND status IN ('pending','verified','authorized')`,
      [r.user_id, r.scope, id, this.now()]);
      await this.audit(c, actor, id, 'recovery.authorized', { userId: r.user_id, scope: r.scope });
    });
    return { resetToken: token, expiresAt: expires.toISOString() };
  }

  private async refuseActiveTrip(c: PoolClient, r: Case) {
    if (r.scope === 'driver' && (await c.query(
      "SELECT 1 FROM trips WHERE driver_id=$1 AND status IN ('assigned','in_progress')", [r.user_id])).rowCount)
      throw conflict('Resolve the active trip first.');
  }

  async reject(actor: string, id: string, reason: string) {
    await transaction(this.pool, async (c) => {
      const r = await this.locked(c, id);
      if (!['pending', 'verified', 'authorized'].includes(r.status)) throw conflict('This case is already finished.');
      await c.query("UPDATE account_recovery_cases SET status='rejected',finished_at=$2,token_hash=NULL WHERE id=$1", [id, this.now()]);
      await this.audit(c, actor, id, 'recovery.rejected', { userId: r.user_id, scope: r.scope, reason });
    });
    return { ok: true as const };
  }

  private async requiresPin(c: Pool | PoolClient, account: Case) {
    if (account.scope !== 'customer' || !this.hashCustomerPin) return false;
    const grant = await c.query(`SELECT 1 FROM operator_role_grants
      WHERE user_id=$1 AND role IN ('driver','seller') AND status='active' LIMIT 1`, [account.user_id]);
    return !grant.rowCount;
  }

  /** Sets the new credential, ends that role's sessions and PINs, and never signs the person in. */
  async reset(token: string, newPassword: string, ip: string) {
    this.rate('reset:' + ip, 20);
    const hash = this.digest('token', token);
    const found = (await this.pool.query<Case>(`SELECT * FROM account_recovery_cases
      WHERE token_hash=$1 AND status='authorized' AND token_expires_at>$2`, [hash, this.now()])).rows[0];
    if (!found) throw badReset();
    // Account type determines the new credential, never the supplied text.
    const pinReset = await this.requiresPin(this.pool, found);
    if (pinReset && !/^\d{4}$/.test(newPassword)) throw new HttpError(400, 'Enter a four-digit customer PIN.');
    // A weak password is refused without using up the code.
    if (!pinReset && passwordProblem(newPassword, found.phone)) throw new HttpError(400, PASSWORD_MESSAGE);
    if (this.hashing >= 2) throw new RateLimitError(1);
    this.hashing++;
    let passwordHash: string;
    try { passwordHash = pinReset ? await this.hashCustomerPin!(found.phone, newPassword) : await hashCredential(newPassword); } finally { this.hashing--; }

    await transaction(this.pool, async (c) => {
      const r = await this.locked(c, found.id);
      // Checked again under the lock: the code may have been used or replaced meanwhile.
      const live = await c.query(`SELECT 1 FROM account_recovery_cases WHERE id=$1 AND token_hash=$2
        AND status='authorized' AND token_expires_at>$3`, [r.id, hash, this.now()]);
      if (!live.rowCount || await this.credential(c, r.user_id, r.scope) !== r.credential_hash) throw badReset();
      await this.refuseActiveTrip(c, r);
      if (r.scope === 'customer') {
        if (await this.requiresPin(c, r) !== pinReset) throw badReset();
        await c.query(`UPDATE customer_auth_accounts SET password_hash=$2,pin_hash=$3,failed_logins=0,
          locked_until=NULL WHERE user_id=$1`, [r.user_id, pinReset ? null : passwordHash, pinReset ? passwordHash : null]);
      } else if (r.scope === 'seller') {
        await c.query('UPDATE seller_credentials SET password_hash=$2 WHERE user_id=$1', [r.user_id, passwordHash]);
      } else {
        await c.query(`UPDATE users SET password_hash=$2,pin_hash=NULL,password_set_at=$3,failed_login_count=0,
          locked_until=NULL WHERE id=$1`, [r.user_id, passwordHash, this.now()]);
        await c.query(`UPDATE email_tokens SET consumed_at=$2 WHERE user_id=$1 AND purpose='reset_password'
          AND consumed_at IS NULL`, [r.user_id, this.now()]);
      }
      const sessions = (await c.query(`UPDATE device_sessions SET revoked_at=$3
        WHERE user_id=$1 AND audience=$2 AND revoked_at IS NULL`, [r.user_id, r.scope, this.now()])).rowCount;
      await c.query("UPDATE account_recovery_cases SET status='used',finished_at=$2,token_hash=NULL WHERE id=$1", [r.id, this.now()]);
      await this.audit(c, null, r.id, 'recovery.password_reset', { userId: r.user_id, scope: r.scope, sessionsRevoked: sessions });
    });
    // The owner must not stay slowed down by earlier wrong guesses.
    await this.clearGuessLimits(found.phone);
    return { ok: true as const };
  }
}
