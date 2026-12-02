import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { RateLimitError, UnauthorizedError } from '../errors.js';
import type { SettingsService } from '../services/settings.js';
import { type AuthContext, resolveOptionalAuth } from './auth.js';

interface Bucket {
  count: number;
  resetAtMs: number;
}

/**
 * Per-user rate limiter keyed by `user:<sessionTokenHash>`.
 * Falls back to `ip:<request.ip>` ONLY when the request is unauthenticated.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private lastPrunedAtMs = 0;

  constructor(
    private readonly pool: Pool,
    private readonly settings: SettingsService,
    private readonly authTokenPepper: string,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  async check(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const {
      windowSeconds,
      maxAuthedRequests: maxAuthed,
      maxUnauthedRequests: maxUnauthed,
    } = await this.settings.getRateLimitPolicy();

    let auth: AuthContext | undefined;
    try {
      auth = await resolveOptionalAuth(
        request,
        this.pool,
        this.authTokenPepper,
        this.nowFn,
      );
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        throw err;
      }
      // Invalid/expired bearer tokens are bucketed by IP here and rejected as 401 by auth middleware.
      auth = undefined;
    }

    const key = auth ? `user:${auth.tokenHash}` : `ip:${request.ip}`;
    const limit = auth ? maxAuthed : maxUnauthed;

    const nowMs = this.nowFn();
    const windowMs = windowSeconds * 1000;
    this.pruneExpired(nowMs, windowMs);

    const existing = this.buckets.get(key);
    let bucket: Bucket;
    if (!existing || nowMs >= existing.resetAtMs) {
      bucket = { count: 1, resetAtMs: nowMs + windowMs };
      this.buckets.set(key, bucket);
    } else {
      existing.count += 1;
      bucket = existing;
    }

    const remaining = Math.max(0, limit - bucket.count);
    reply.header('X-RateLimit-Limit', String(limit));
    reply.header('X-RateLimit-Remaining', String(remaining));

    if (bucket.count > limit) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAtMs - nowMs) / 1000));
      throw new RateLimitError(retryAfterSec);
    }
  }

  private pruneExpired(nowMs: number, windowMs: number): void {
    if (nowMs - this.lastPrunedAtMs < windowMs) {
      return;
    }
    this.lastPrunedAtMs = nowMs;
    for (const [k, v] of this.buckets.entries()) {
      if (nowMs >= v.resetAtMs) {
        this.buckets.delete(k);
      }
    }
  }
}
