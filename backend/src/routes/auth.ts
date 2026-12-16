import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireAuth } from '../middleware/auth.js';
import type { OtpService } from '../services/otp.js';
import { normalizedPhoneSchema } from './validation.js';

const requestOtpBodySchema = z.object({
  phone: normalizedPhoneSchema,
  purpose: z.enum(['signup', 'new_device', 'driver_register']).default('signup'),
});

const verifyOtpBodySchema = z.object({
  phone: normalizedPhoneSchema,
  purpose: z.enum(['signup', 'new_device', 'driver_register']).default('signup'),
  code: z
    .string()
    .trim()
    .regex(/^[0-9]{4,10}$/, 'Invalid OTP code format'),
  deviceId: z.string().trim().min(4).max(128),
  fullName: z.string().trim().min(1).max(120).optional(),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: {
    pool: Pool;
    otpService: OtpService;
    authTokenPepper: string;
    nowFn?: () => number;
  },
): void {
  const requireAuth = createRequireAuth(
    deps.pool,
    deps.authTokenPepper,
    deps.nowFn,
  );

  app.post('/auth/otp/request', async (request, reply) => {
    const body = requestOtpBodySchema.parse(request.body);
    const result = await deps.otpService.requestOtp(body);
    return reply.code(200).send(result);
  });

  app.post('/auth/otp/verify', async (request, reply) => {
    const body = verifyOtpBodySchema.parse(request.body);
    const result = await deps.otpService.verifyOtp(body);
    return reply.code(200).send(result);
  });

  app.post('/auth/logout', { preHandler: [requireAuth] }, async (request) => {
    const { sessionId, tokenHash } = request.auth!;
    await deps.pool.query(
      'UPDATE device_sessions SET revoked_at=now() WHERE id=$1 AND refresh_hash=$2 AND revoked_at IS NULL',
      [sessionId, tokenHash],
    );
    return { revoked: true };
  });

  app.get('/auth/me', { preHandler: [requireAuth] }, async (request, reply) => {
    const auth = request.auth!;
    return reply.code(200).send({
      userId: auth.userId,
      roles: Array.from(auth.roles),
    });
  });
}

export { requestOtpBodySchema, verifyOtpBodySchema };
