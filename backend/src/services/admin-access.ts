import type { Pool, PoolClient } from 'pg';
import { HttpError, UnauthorizedError, ForbiddenError } from '../errors.js';
import type { AdminRole } from '../middleware/admin.js';
import type { AuthContext } from '../middleware/auth.js';
import { generateOpaqueToken, hmacSha256Hex } from './crypto.js';
import { hashCredential, verifyCredential, verifyDummyCredential } from './credentials.js';
import { base32, newSeed, seal, unseal, consume } from './admin-totp.js';

async function setting(c: PoolClient, key: string) {
  const value = (await c.query('SELECT value FROM settings WHERE key=$1', ['admin.' + key])).rows[0]
    ?.value;
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid admin policy');
  return value as number;
}
async function audit(
  c: PoolClient,
  actor: string | null,
  action: string,
  target: string,
  details: object = {},
) {
  await c.query(
    "INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data) VALUES($1,$2,'admin_account',$3,$4)",
    [actor, 'admin.' + action, target, details],
  );
}
const conflict = () => new HttpError(409, 'Account or invitation unavailable');
export class AdminAccess {
  constructor(
    private pool: Pool,
    private pepper: string,
    private hex: string | undefined,
    private clock = Date.now,
  ) {}
  private key() {
    if (!this.hex || !/^[0-9a-f]{64}$/i.test(this.hex))
      throw new HttpError(503, 'Admin authentication unavailable');
    return Buffer.from(this.hex, 'hex');
  }
  private async transaction<T>(fn: (c: PoolClient) => Promise<T>) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const result = await fn(c);
      await c.query('COMMIT');
      return result;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  private inviteHash(token: string) {
    return hmacSha256Hex(this.pepper, 'enroll:' + token);
  }
  private async superAccess(c: PoolClient, auth: AuthContext) {
    // Serialize privilege changes and recheck the actor inside the write transaction.
    await c.query('SELECT pg_advisory_xact_lock(710011)');
    const row = await c.query(
      `SELECT 1 FROM admin_accounts a JOIN admin_sessions s USING(user_id)
 JOIN users u ON u.id=a.user_id WHERE a.user_id=$1 AND a.enabled AND a.is_super
 AND u.is_active AND u.is_admin AND u.deleted_at IS NULL AND s.token_hash=$2
 AND s.revoked_at IS NULL AND s.expires_at>$3 AND s.verified_at+$4*interval '1 minute'>$3 FOR UPDATE`,
      [auth.userId, auth.tokenHash, new Date(this.clock()), await setting(c, 'fresh_minutes')],
    );
    if (!row.rowCount) throw new ForbiddenError();
  }
  // Only the local bootstrap CLI may pass a null actor.
  async invite(actor: AuthContext | null, userId: string, email: string, role: AdminRole) {
    this.key();
    return this.transaction(async (c) => {
      if (actor) await this.superAccess(c, actor);
      else {
        await c.query('SELECT pg_advisory_xact_lock(710011)');
        if (role !== 'super' || (await c.query('SELECT 1 FROM admin_accounts LIMIT 1')).rowCount)
          throw conflict();
        await c.query(
          'UPDATE admin_invitations SET revoked_at=now(),totp_ciphertext=NULL WHERE invited_by IS NULL AND revoked_at IS NULL',
        );
      }
      const user = await c.query(
        `SELECT id FROM users WHERE id=$1 AND is_active AND deleted_at IS NULL AND phone_verified_at IS NOT NULL FOR UPDATE`,
        [userId],
      );
      if (
        !user.rowCount ||
        (
          await c.query('SELECT 1 FROM admin_accounts WHERE user_id=$1 OR email=$2', [
            userId,
            email,
          ])
        ).rowCount
      )
        throw conflict();
      await c.query(
        'UPDATE admin_invitations SET revoked_at=now(),totp_ciphertext=NULL WHERE user_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL',
        [userId],
      );
      const token = generateOpaqueToken();
      const expiresAt = new Date(this.clock() + 60000 * (await setting(c, 'invite_minutes')));
      const result = await c.query(
        `INSERT INTO admin_invitations(user_id,email,assigned_role,token_hash,invited_by,expires_at)
 VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
        [userId, email, role, this.inviteHash(token), actor?.userId ?? null, expiresAt],
      );
      await audit(c, actor?.userId ?? null, 'invite', userId, { role });
      return { invitationId: result.rows[0].id, token, expiresAt };
    });
  }
  async revoke(actor: AuthContext, id: string) {
    return this.transaction(async (c) => {
      await this.superAccess(c, actor);
      const r = await c.query(
        'UPDATE admin_invitations SET revoked_at=now(),totp_ciphertext=NULL WHERE id=$1 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING user_id',
        [id],
      );
      if (!r.rowCount) throw conflict();
      await audit(c, actor.userId, 'cancel_invitation', r.rows[0].user_id);
      return { revoked: true };
    });
  }
  private async invitation(c: PoolClient, user: string, token: string) {
    const row = (
      await c.query(
        `SELECT i.* FROM admin_invitations i JOIN users u ON u.id=i.user_id
 WHERE i.token_hash=$1 AND i.user_id=$2 AND i.revoked_at IS NULL AND i.accepted_at IS NULL
 AND i.expires_at>$3 AND u.is_active AND u.phone_verified_at IS NOT NULL AND u.deleted_at IS NULL FOR UPDATE OF i`,
        [this.inviteHash(token), user, new Date(this.clock())],
      )
    ).rows[0];
    if (!row) throw new UnauthorizedError();
    return row;
  }
  async begin(user: string, token: string) {
    const key = this.key();
    return this.transaction(async (c) => {
      const i = await this.invitation(c, user, token);
      if (i.totp_ciphertext) throw conflict();
      const seed = newSeed();
      await c.query('UPDATE admin_invitations SET totp_ciphertext=$1 WHERE id=$2', [
        seal(key, user, seed),
        i.id,
      ]);
      await audit(c, user, 'enrollment_started', user);
      const secret = base32(seed);
      return {
        secret,
        uri:
          'otpauth://totp/NijoMart:' +
          encodeURIComponent(i.email) +
          '?secret=' +
          secret +
          '&issuer=NijoMart&digits=6&period=30',
      };
    });
  }
  async activate(user: string, token: string, password: string, code: string) {
    const key = this.key();
    const ok = await this.transaction(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(710011)');
      const i = await this.invitation(c, user, token);
      if (!i.totp_ciphertext) throw conflict();
      const counter = consume(unseal(key, user, i.totp_ciphertext), code, this.clock(), -1);
      if (counter === null) {
        await c.query(
          `UPDATE admin_invitations SET failures=failures+1,revoked_at=CASE WHEN failures+1>=$2 THEN now() END WHERE id=$1`,
          [i.id, await setting(c, 'max_failures')],
        );
        await audit(c, user, 'enrollment_failed', user);
        return false;
      }
      const added = await c.query(
        `INSERT INTO admin_accounts(user_id,email,password_hash,totp_ciphertext,last_counter,is_super)
 VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [
          user,
          i.email,
          await hashCredential(password),
          i.totp_ciphertext,
          counter,
          i.assigned_role === 'super',
        ],
      );
      if (!added.rowCount) throw conflict();
      await c.query('UPDATE users SET is_admin=true WHERE id=$1', [user]);
      await this.setRoles(
        c,
        user,
        i.assigned_role === 'super' ? [] : [i.assigned_role],
        i.invited_by,
      );
      await c.query(
        'UPDATE admin_invitations SET accepted_at=now(),totp_ciphertext=NULL WHERE id=$1',
        [i.id],
      );
      await audit(c, user, 'activated', user, { role: i.assigned_role });
      return true;
    });
    if (!ok) throw new UnauthorizedError();
    return { activated: true };
  }
  private async setRoles(c: PoolClient, user: string, roles: AdminRole[], actor: string | null) {
    await c.query('UPDATE admin_permissions SET is_active=false WHERE user_id=$1', [user]);
    for (const role of roles)
      await c.query(
        `INSERT INTO admin_permissions(user_id,admin_role,granted_by) VALUES($1,$2,$3)
 ON CONFLICT(user_id,admin_role) DO UPDATE SET is_active=true,granted_by=excluded.granted_by`,
        [user, role, actor],
      );
  }
  async update(actor: AuthContext, user: string, enabled: boolean, roles?: AdminRole[]) {
    return this.transaction(async (c) => {
      await this.superAccess(c, actor);
      if (actor.userId === user) throw new ForbiddenError();
      const a = (
        await c.query('SELECT is_super FROM admin_accounts WHERE user_id=$1 FOR UPDATE', [user])
      ).rows[0];
      if (!a || (a.is_super && roles)) throw conflict();
      if (roles) await this.setRoles(c, user, roles, actor.userId);
      await c.query('UPDATE admin_accounts SET enabled=$2 WHERE user_id=$1', [user, enabled]);
      await c.query('UPDATE users SET is_admin=$2 WHERE id=$1', [user, enabled]);
      await c.query(
        'UPDATE admin_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',
        [user],
      );
      if (!enabled)
        await c.query(
          'UPDATE admin_invitations SET revoked_at=now(),totp_ciphertext=NULL WHERE invited_by=$1 AND accepted_at IS NULL AND revoked_at IS NULL',
          [user],
        );
      await audit(c, actor.userId, 'access_changed', user, { enabled, roles });
      return { userId: user, enabled };
    });
  }
  async login(email: string, password: string, code: string, prior?: AuthContext) {
    const key = this.key();
    const result = await this.transaction(async (c) => {
      const a = (
        await c.query(
          `SELECT a.* FROM admin_accounts a JOIN users u ON a.user_id=u.id
 WHERE a.email=$1 AND u.is_admin AND u.is_active AND u.deleted_at IS NULL AND a.enabled
 AND (a.is_super OR EXISTS(SELECT 1 FROM admin_permissions p WHERE p.user_id=a.user_id AND p.is_active))
 FOR UPDATE OF a`,
          [email],
        )
      ).rows[0];
      const now = this.clock();
      if (!a || (prior && a.user_id !== prior.userId) || a.locked_until > new Date(now)) {
        await verifyDummyCredential(password);
        return null;
      }
      const valid = await verifyCredential(a.password_hash, password);
      const counter = valid
        ? consume(unseal(key, a.user_id, a.totp_ciphertext), code, now, Number(a.last_counter))
        : null;
      if (counter === null) {
        const failures = a.failures + 1;
        const lock = failures >= (await setting(c, 'max_failures'));
        await c.query('UPDATE admin_accounts SET failures=$1,locked_until=$2 WHERE user_id=$3', [
          lock ? 0 : failures,
          lock ? new Date(now + 60000 * (await setting(c, 'lock_minutes'))) : null,
          a.user_id,
        ]);
        await audit(c, a.user_id, lock ? 'locked' : 'login_failed', a.user_id);
        return null;
      }
      const token = 'adm.' + generateOpaqueToken();
      const hash = hmacSha256Hex(this.pepper, token);
      const at = new Date(now);
      let expiresAt = new Date(now + 3600000 * (await setting(c, 'session_hours')));
      if (prior) {
        const session = await c.query(
          `UPDATE admin_sessions SET token_hash=$1,verified_at=$2,last_seen_at=$2 WHERE token_hash=$3 AND user_id=$4 AND revoked_at IS NULL AND expires_at>$2 RETURNING expires_at`,
          [hash, at, prior.tokenHash, a.user_id],
        );
        if (!session.rowCount) throw new UnauthorizedError();
        expiresAt = session.rows[0].expires_at;
      } else {
        await c.query(
          'INSERT INTO admin_sessions(user_id,token_hash,created_at,last_seen_at,verified_at,expires_at) VALUES($1,$2,$3,$3,$3,$4)',
          [a.user_id, hash, at, expiresAt],
        );
      }
      await c.query(
        'UPDATE admin_accounts SET failures=0,locked_until=NULL,last_counter=$1 WHERE user_id=$2',
        [counter, a.user_id],
      );
      await audit(c, a.user_id, prior ? 'reauthenticated' : 'login', a.user_id);
      return { token, expiresAt };
    });
    if (!result) throw new UnauthorizedError();
    return result;
  }
  async logout(auth: AuthContext) {
    return this.transaction(async (c) => {
      await c.query('UPDATE admin_sessions SET revoked_at=now() WHERE token_hash=$1', [
        auth.tokenHash,
      ]);
      await audit(c, auth.userId, 'logout', auth.userId);
      return { revoked: true };
    });
  }
  async list() {
    return (
      await this.pool.query(`SELECT a.user_id,a.email,a.enabled,a.is_super,
 ARRAY(SELECT admin_role FROM admin_permissions p WHERE p.user_id=a.user_id AND p.is_active ORDER BY admin_role) roles
 FROM admin_accounts a ORDER BY a.created_at`)
    ).rows;
  }
}
