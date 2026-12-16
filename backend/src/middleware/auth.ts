import { resolveAdmin, type AdminIdentity } from './admin.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { ForbiddenError, UnauthorizedError } from '../errors.js';
import { hmacSha256Hex } from '../services/crypto.js';

export type UserRole = 'customer' | 'seller' | 'driver' | 'admin';

export interface AuthContext {
  userId: string;
  sessionId: string;
  tokenHash: string;
  roles: ReadonlySet<UserRole>;
  admin?: AdminIdentity;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

export function extractBearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

/**
 * Resolve `request.auth` from a Bearer token if present and valid.
 * Never throws when no token is provided; throws `UnauthorizedError` if a token
 * is present but invalid, expired, revoked, or belongs to an inactive user.
 */
export async function resolveOptionalAuth(
  request: FastifyRequest,
  pool: Pool,
  authTokenPepper: string,
  nowFn: () => number = () => Date.now(),
): Promise<AuthContext | undefined> {
  if (request.auth) {
    return request.auth;
  }

  const token = extractBearerToken(request);
  if (!token) {
    return undefined;
  }

  const tokenHash = hmacSha256Hex(authTokenPepper, token);
  if (token.startsWith('adm.')) {
    if (!request.routeOptions.url?.startsWith('/admin/')) throw new ForbiddenError();
    request.auth = await resolveAdmin(pool, tokenHash, nowFn());
    return request.auth;
  }
  const res = await pool.query<{
    session_id: string;
    user_id: string;
    expires_at: Date;
    revoked_at: Date | null;
    is_active: boolean;
    deleted_at: Date | null;
    is_seller: boolean;
    is_driver: boolean;
  }>(
    `SELECT
       ds."id" AS "session_id",
       ds."user_id",
       ds."expires_at",
       ds."revoked_at",
       u."is_active",
       u."deleted_at",
       EXISTS (
         SELECT 1 FROM "shops" s
         WHERE s."seller_user_id" = u."id" AND s."is_active" = true
       ) AS "is_seller",
       EXISTS (
         SELECT 1 FROM "driver_profiles" dp
         WHERE dp."user_id" = u."id" AND dp."status" IN ('pending', 'approved')
       ) AS "is_driver"
     FROM "device_sessions" ds
     JOIN "users" u ON u."id" = ds."user_id"
     WHERE ds."refresh_hash" = $1
     LIMIT 1`,
    [tokenHash],
  );

  const row = res.rows[0];
  if (!row) {
    throw new UnauthorizedError('Unknown session token');
  }
  if (row.revoked_at !== null) {
    throw new UnauthorizedError('Session revoked');
  }
  if (new Date(row.expires_at).getTime() <= nowFn()) {
    throw new UnauthorizedError('Session expired');
  }
  if (!row.is_active || row.deleted_at !== null) {
    throw new UnauthorizedError('User inactive or deleted');
  }

  const roles = new Set<UserRole>(['customer']);
  if (row.is_seller) {
    roles.add('seller');
  }
  if (row.is_driver) {
    roles.add('driver');
  }


  const auth: AuthContext = {
    userId: row.user_id,
    sessionId: row.session_id,
    tokenHash,
    roles,
  };
  request.auth = auth;
  return auth;
}

/**
 * Create a Fastify preHandler that requires a valid authenticated session.
 */
export function createRequireAuth(
  pool: Pool,
  authTokenPepper: string,
  nowFn: () => number = () => Date.now(),
) {
  return async function requireAuth(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const auth = await resolveOptionalAuth(request, pool, authTokenPepper, nowFn);
    if (!auth) {
      throw new UnauthorizedError('Missing authorization header');
    }
  };
}

/**
 * Create a Fastify preHandler that requires the authenticated user to hold
 * at least one of the allowed roles.
 */
export function createRequireRole(
  pool: Pool,
  authTokenPepper: string,
  allowedRoles: readonly UserRole[],
  nowFn: () => number = () => Date.now(),
) {
  return async function requireRole(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const auth = await resolveOptionalAuth(request, pool, authTokenPepper, nowFn);
    if (!auth) {
      throw new UnauthorizedError('Missing authorization header');
    }

    const hasRole = allowedRoles.some((role) => auth.roles.has(role));
    if (!hasRole) {
      throw new ForbiddenError(`Missing required role (${allowedRoles.join(', ')})`);
    }
  };
}

export function createRequireApprovedDriver(
  pool: Pool,
  authTokenPepper: string,
  nowFn: () => number = () => Date.now(),
) {
  const requireDriver = createRequireRole(
    pool,
    authTokenPepper,
    ['driver'],
    nowFn,
  );

  return async function requireApprovedDriver(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    await requireDriver(request, reply);
    const auth = request.auth!;
    const result = await pool.query(
      `SELECT 1 FROM "driver_profiles"
       WHERE "user_id" = $1 AND "status" = 'approved'`,
      [auth.userId],
    );
    if (!result.rowCount) {
      throw new ForbiddenError('Approved driver status required');
    }
  };
}
