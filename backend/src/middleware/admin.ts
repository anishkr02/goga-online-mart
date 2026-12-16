import type { Pool } from 'pg';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { ForbiddenError, UnauthorizedError } from '../errors.js';
import { createRequireAuth, type AuthContext } from './auth.js';
export type AdminRole = 'super' | 'operations' | 'finance' | 'support';
export interface AdminIdentity {
  roles: AdminRole[];
  fresh: boolean;
}

export async function resolveAdmin(pool: Pool, hash: string, now: number): Promise<AuthContext> {
  const row = (
    await pool.query(
      `
 UPDATE admin_sessions s SET last_seen_at=greatest(s.last_seen_at,$2)
 FROM admin_accounts a JOIN users u ON u.id=a.user_id
 WHERE s.user_id=a.user_id AND s.token_hash=$1 AND s.revoked_at IS NULL
 AND a.enabled AND u.is_active AND u.is_admin AND u.deleted_at IS NULL
 AND s.expires_at>$2 AND s.last_seen_at + (SELECT value::int FROM settings WHERE key='admin.idle_minutes')*interval '1 minute'>$2
 RETURNING s.id,s.user_id,a.is_super,
 s.verified_at+(SELECT value::int FROM settings WHERE key='admin.fresh_minutes')*interval '1 minute'>$2 AS fresh,
 ARRAY(SELECT admin_role FROM admin_permissions p WHERE p.user_id=s.user_id AND p.is_active) AS roles
 `,
      [hash, new Date(now)],
    )
  ).rows[0];
  if (!row) throw new UnauthorizedError();
  const roles: AdminRole[] = row.is_super ? ['super'] : row.roles;
  if (!roles.length) throw new ForbiddenError();
  return {
    userId: row.user_id,
    sessionId: row.id,
    tokenHash: hash,
    roles: new Set(row.is_super ? ['admin'] : []),
    admin: { roles, fresh: row.fresh },
  };
}

export function adminGuard(
  pool: Pool,
  pepper: string,
  now: () => number,
  allowed: AdminRole[],
  fresh = false,
) {
  const auth = createRequireAuth(pool, pepper, now);
  return async (req: FastifyRequest, reply: FastifyReply) => {
    await auth(req, reply);
    const admin = req.auth!.admin;
    if (!admin || (!admin.roles.includes('super') && !admin.roles.some((r) => allowed.includes(r))))
      throw new ForbiddenError();
    if (fresh && !admin.fresh) throw new ForbiddenError('Reauthentication required');
  };
}
