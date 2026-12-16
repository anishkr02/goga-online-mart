import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireAuth, createRequireRole } from '../middleware/auth.js';
import { DriverAuthService, EmailDeliveryError } from '../services/driver-auth.js';
import { normalizedPhoneSchema } from './validation.js';

const registerBodySchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  email: z.string().trim().email().transform((email) => email.toLowerCase()),
  password: z.string(),
  vehicleType: z.enum(['tum_tum', 'bike', 'scooty', 'cycle']),
});

const passwordLoginBodySchema = z.object({
  phone: normalizedPhoneSchema,
  password: z.string(),
  deviceId: z.string().trim().min(4).max(128),
});

const pinLoginBodySchema = z.object({
  phone: normalizedPhoneSchema,
  pin: z.string(),
  deviceId: z.string().trim().min(4).max(128),
});

const setPinBodySchema = z.object({
  password: z.string(),
  pin: z.string(),
});

const tokenBodySchema = z.object({
  token: z.string().min(40).max(64),
});

const resetPasswordBodySchema = tokenBodySchema.extend({
  newPassword: z.string(),
});

export function registerDriverRoutes(
  app: FastifyInstance,
  deps: {
    pool: Pool;
    authTokenPepper: string;
    service: DriverAuthService;
    nowFn?: () => number;
  },
): void {
  const requireAuth = createRequireAuth(deps.pool, deps.authTokenPepper, deps.nowFn);
  const requireDriver = createRequireRole(
    deps.pool,
    deps.authTokenPepper,
    ['driver'],
    deps.nowFn,
  );

  app.post('/driver/register', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = registerBodySchema.parse(request.body);
    try {
      const result = await deps.service.registerDriver({
        ...body,
        userId: request.auth!.userId,
      });
      return reply.code(200).send(result);
    } catch (err) {
      if (err instanceof EmailDeliveryError) {
        request.log.error({ error: err.message }, 'Driver verification email delivery failed');
        return reply.code(200).send({ ok: true });
      }
      throw err;
    }
  });

  app.post('/driver/email/verify', async (request, reply) => {
    const body = tokenBodySchema.parse(request.body);
    return reply.code(200).send(await deps.service.verifyEmail(body.token));
  });

  app.post('/driver/login', async (request, reply) => {
    const body = passwordLoginBodySchema.parse(request.body);
    return reply.code(200).send(await deps.service.loginWithPassword(body));
  });

  app.post('/driver/pin/set', { preHandler: [requireDriver] }, async (request, reply) => {
    const body = setPinBodySchema.parse(request.body);
    const auth = request.auth!;
    return reply.code(200).send(
      await deps.service.setPin({
        userId: auth.userId,
        sessionId: auth.sessionId,
        ...body,
      }),
    );
  });

  app.post('/driver/login/pin', async (request, reply) => {
    const body = pinLoginBodySchema.parse(request.body);
    return reply.code(200).send(await deps.service.loginWithPin(body));
  });

  app.post('/driver/password/forgot', async (request, reply) => {
    const body = z.object({ email: z.string().trim().email() }).parse(request.body);
    try {
      const result = await deps.service.requestPasswordReset(body.email);
      return reply.code(200).send(result);
    } catch (err) {
      if (err instanceof EmailDeliveryError) {
        request.log.error({ error: err.message }, 'Password reset email delivery failed');
        return reply.code(200).send({
          message: 'If the email is registered, instructions will be sent.',
        });
      }
      throw err;
    }
  });

  app.post('/driver/password/reset', async (request, reply) => {
    const body = resetPasswordBodySchema.parse(request.body);
    return reply.code(200).send(
      await deps.service.resetPassword(body.token, body.newPassword),
    );
  });
}

export { registerBodySchema, passwordLoginBodySchema, pinLoginBodySchema, setPinBodySchema, tokenBodySchema, resetPasswordBodySchema };
