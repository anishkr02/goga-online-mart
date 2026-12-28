import { ForbiddenError } from './errors.js';
import {registerSellerPreview} from './routes/seller-preview.js';
import {registerSellerBills} from './routes/seller-bills.js';
import {registerSellerStatements} from './routes/seller-statements.js';
import { registerDriverOffboarding } from './routes/driver-offboarding.js';
import { registerManualDriverPayouts } from './routes/manual-driver-payouts.js';
import {registerSettlements} from './routes/settlements.js';
import {registerAccounts} from './routes/accounts.js';
import {registerTrips} from './routes/trips.js';
import { registerAvailability } from './routes/availability.js';
import { registerDriverPush } from './routes/driver-push.js';
import { registerReporting } from './routes/admin-reporting.js';
import { registerReviews } from './routes/admin-reviews.js';
import { registerClaims } from './routes/claims.js';
import { registerDashboard } from './routes/admin-dashboard.js';
import { registerAdminAuth } from './routes/admin-auth.js';
import { registerSellerOrders } from './routes/seller-orders.js';
import { SellerOrders } from './services/seller-orders.js';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { ZodError } from 'zod';
import { HttpError, UsePasswordLoginError } from './errors.js';
import { createRequireApprovedDriver } from './middleware/auth.js';
import { RateLimiter } from './middleware/rate-limit.js';
import { clientRateLimitBucket, verifiedBridgeIp } from './middleware/bridge-ip.js';

declare module 'fastify' { interface FastifyRequest { rateLimitIp: string } }
import { registerAuthRoutes } from './routes/auth.js';
import { registerCustomerAuth } from './routes/customer-auth.js';
import { registerOnboarding } from './routes/onboarding.js';
import { OnboardingService } from './services/onboarding.js';
import { registerAccountRecovery } from './routes/account-recovery.js';
import { AccountRecoveryService } from './services/account-recovery.js';
import { DisabledSmsSender } from './services/sms.js';
import { CustomerAuthService } from './services/customer-auth.js';
import { registerDriverRoutes } from './routes/driver.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerOrderRoutes } from './routes/orders.js';
import { registerPaymentRoutes } from './routes/payments.js';
import { registerCatalogueRoutes } from './routes/catalogue.js';
import { registerProductRoutes } from './routes/products.js';
import { registerShopRoutes } from './routes/shops.js';
import type { PaymentGateway } from './services/gateway.js';
import { PaymentService } from './services/payments.js';
import { RefundService } from './services/refunds.js';
import { registerQuoteRoutes } from './routes/quotes.js';
import type { DistanceProvider } from './pricing/distance.js';
import { GoogleRoutesProvider } from './pricing/google-routes.js';
import { DriverAuthService } from './services/driver-auth.js';
import { ConsoleMockEmailSender, type EmailSender } from './services/email.js';
import { OtpService } from './services/otp.js';
import { SettingsService } from './services/settings.js';
import { ConsoleMockSmsSender, type SmsSender } from './services/sms.js';

export interface BuildAppOptions {
  customerPinOnly?: boolean;
  pool: Pool;
  corsOrigin: string;
  otpPepper: string;
  authTokenPepper: string;
  trustProxy?: boolean;
  bridgeIpSecret?: string;
  appBaseUrl?: string;
  logLevel?: string;
  smsSender?: SmsSender;
  emailSender?: EmailSender;
  distanceProvider?: DistanceProvider;
  adminTotpKey?: string;
  googleRoutesApiKey?: string;
  paymentGateway?: PaymentGateway;
  manualDriverPayoutKey?: string;
  nowFn?: () => number;
  registerDocumentation?: (app: FastifyInstance) => void;
  registerExtraRoutes?: (
    app: FastifyInstance,
    deps: {
      pool: Pool;
      settings: SettingsService;
      authTokenPepper: string;
      nowFn: () => number;
      createRequireApprovedDriver: () => ReturnType<typeof createRequireApprovedDriver>;
    },
  ) => void;
}

/**
 * Build the Fastify application.
 * Error handling is registered BEFORE CORS so error responses retain CORS headers.
 */
export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  if (options.manualDriverPayoutKey && options.paymentGateway) throw new Error('Manual driver payouts require payment provider off');
  if (options.bridgeIpSecret && (options.trustProxy || !/^[a-fA-F0-9]{64}$/.test(options.bridgeIpSecret)))
    throw new Error('Signed bridge IP requires a 64-hex secret and TRUST_PROXY=false');
  const nowFn = options.nowFn ?? (() => Date.now());
  const app = Fastify({
    trustProxy: options.trustProxy ?? false,
    disableRequestLogging: true,
    logger: {
      level: options.logLevel ?? 'info',
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["x-nijomart-client-ip"]',
          'req.headers["x-nijomart-client-ts"]',
          'req.headers["x-nijomart-client-signature"]',
          'req.body.email',
          'req.body.newPassword',
          'req.body.phone',
          'req.body.confirmPhone',
          'req.body.senderPhone',
          'req.body.deviceToken',
          'req.body.token',
          'req.body.code',
          'req.body.password',
          'req.body.pin',
          'req.body.image',
            'req.body.holderName',
            'req.body.accountNumber',
            'req.body.upiId',
        ],
        censor: '[REDACTED]',
      },
    },
  });

  // Only route templates belong in access logs. URLs can contain recovery tokens.
  app.addHook('onResponse', async (request, reply) => {
    const durationMs = Math.round(reply.elapsedTime);
    const fields = { method: request.method, route: request.routeOptions.url ?? 'unmatched',
      status: reply.statusCode, durationMs };
    if (reply.statusCode >= 500 || durationMs >= 1000) request.log.warn(fields, 'API response');
    else request.log.info(fields, 'API response');
  });

  // Private/API responses must not be retained by browsers or shared proxies.
  // Catalogue is also freshness-sensitive; apply the safe default to all API paths.
  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  });

  // 1. Register error handler BEFORE CORS so 401/403/429/500 responses preserve CORS headers.
  app.setErrorHandler((err, request, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'Validation error',
        issues: err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    if (err instanceof UsePasswordLoginError) {
      return reply.code(401).send({ error: err.publicMessage });
    }

    if (err instanceof HttpError) {
      if (err.headers) {
        for (const [k, v] of Object.entries(err.headers)) {
          reply.header(k, v);
        }
      }
      if (err.statusCode === 401) {
        request.log.warn({ reason: err.message }, 'Unauthorized request');
        return reply.code(401).send({ error: 'Unauthorized' });
      }
      return reply.code(err.statusCode).send({ error: err.publicMessage });
    }

    request.log.error({ category: err instanceof Error ? err.name : 'Unknown' }, 'Unhandled server error');
    return reply.code(500).send({ error: 'Internal server error' });
  });

  // 2. Register CORS.
  const origins = options.corsOrigin
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  await app.register(cors, {
    methods: ["GET","HEAD","POST","PUT","PATCH","DELETE"],
    origin: origins.length === 1 ? origins[0] : origins,
    credentials: true,
  });

  options.registerDocumentation?.(app);

  // 3. Services & per-user rate limiter.
  const settings = new SettingsService(options.pool, nowFn);
  const smsSender = options.smsSender ?? new ConsoleMockSmsSender(true);
  const emailSender = options.emailSender ?? new ConsoleMockEmailSender();
  const driverAuthService = new DriverAuthService(
    options.pool,
    settings,
    emailSender,
    options.authTokenPepper,
    options.appBaseUrl ?? '',
    nowFn,
  );
  const otpService = new OtpService(
    options.pool,
    settings,
    smsSender,
    options.otpPepper,
    options.authTokenPepper,
    nowFn,
  );
  const rateLimiter = new RateLimiter(options.pool, settings, options.authTokenPepper, nowFn);

  app.decorateRequest('rateLimitIp','');
  app.addHook('onRequest', async (request, reply) => {
    request.rateLimitIp = clientRateLimitBucket(verifiedBridgeIp(request,options.bridgeIpSecret,nowFn()) ?? request.ip);
    if (
      request.method === 'OPTIONS' ||
      (options.registerDocumentation && request.routeOptions.url?.startsWith('/docs')) ||
      request.url === '/health' ||
      // Signed by the gateway; limiting it could delay payment confirmation.
      request.url === '/webhooks/payments'
    ) {
      return;
    }
    await rateLimiter.check(request, reply);
  });

  // 4. Routes.
  registerAdminAuth(app, options.pool, options.authTokenPepper, options.adminTotpKey, nowFn);
  registerDashboard(app, options.pool, options.authTokenPepper, nowFn, settings);
  registerAvailability(app, options.pool, options.authTokenPepper, nowFn, settings);
  registerDriverPush(app, options.pool, options.authTokenPepper, nowFn);
  registerTrips(app,options.pool,options.authTokenPepper,nowFn,options.otpPepper);
  registerAccounts(app,options.pool,options.authTokenPepper,nowFn,options.paymentGateway?.name === "mock" && process.env.NODE_ENV !== "production");
  registerReviews(app, options.pool, options.authTokenPepper, nowFn);
  registerClaims(app, options.pool, options.authTokenPepper, nowFn);
  registerSellerPreview(app, options.pool, options.authTokenPepper, nowFn);
  registerSellerBills(app, options.pool, options.authTokenPepper, nowFn);
  registerSellerStatements(app, options.pool, options.authTokenPepper, nowFn);
  registerSettlements(app, options.pool, options.authTokenPepper, nowFn, options.paymentGateway?.name === "mock" && process.env.NODE_ENV !== "production");
  registerDriverOffboarding(app, options.pool, options.authTokenPepper, nowFn);
  registerManualDriverPayouts(app, options.pool, options.authTokenPepper, nowFn, options.manualDriverPayoutKey);
  registerReporting(app, options.pool, options.authTokenPepper, nowFn);
  registerHealthRoutes(app, options.pool);
  // With SMS off, phone codes and self-enrolment are closed: an administrator onboards operators.
  if (smsSender instanceof DisabledSmsSender) {
    const closed = new Set(['/auth/otp/request', '/auth/otp/verify', '/seller/apply', '/driver/register']);
    app.addHook('onRequest', async (request) => {
      if (request.method === 'POST' && closed.has(request.routeOptions.url ?? ''))
        throw new ForbiddenError('Sign-up by phone code is closed. Ask NijoMart to onboard you.');
    });
  }
  const onboarding = new OnboardingService(options.pool, settings, options.authTokenPepper, nowFn);
  const customerAuth = new CustomerAuthService(options.pool, settings, options.authTokenPepper, nowFn);
  registerCustomerAuth(app, options.pool, options.authTokenPepper, nowFn, customerAuth, onboarding, options.customerPinOnly ?? process.env.CUSTOMER_PIN_ONLY === 'true');
  registerAccountRecovery(app, options.pool, options.authTokenPepper, nowFn,
    new AccountRecoveryService(options.pool, options.authTokenPepper, nowFn, async (phone) => {
      customerAuth.clearGuessLimit(phone);
      await onboarding.clearGuessLimit(phone);
    }, options.customerPinOnly ?? process.env.CUSTOMER_PIN_ONLY === 'true'
      ? (phone, pin) => customerAuth.hashAccountPin(phone, pin) : undefined));
  registerOnboarding(app, options.pool, options.authTokenPepper, nowFn, onboarding,
    (userId) => driverAuthService.sendEmailCheck(userId));
  registerAuthRoutes(app, {
    pool: options.pool,
    otpService,
    authTokenPepper: options.authTokenPepper,
    nowFn,
  });
  registerDriverRoutes(app, {
    pool: options.pool,
    authTokenPepper: options.authTokenPepper,
    service: driverAuthService,
    nowFn,
  });
  registerQuoteRoutes(app, {
    pool: options.pool,
    settings,
    authTokenPepper: options.authTokenPepper,
    distanceProvider: options.distanceProvider ?? (options.googleRoutesApiKey
      ? new GoogleRoutesProvider(options.googleRoutesApiKey, settings, (reason) =>
          app.log.warn({ reason }, 'Google Routes unavailable'),
        )
      : undefined),
    nowFn,
  });
  registerOrderRoutes(app, {
    pool: options.pool,
    settings,
    authTokenPepper: options.authTokenPepper,
    nowFn,
  });
  registerPaymentRoutes(app, {
    pool: options.pool,
    authTokenPepper: options.authTokenPepper,
    service: new PaymentService(options.pool, settings, options.paymentGateway, nowFn),
    refunds: new RefundService(options.pool, options.paymentGateway, nowFn),
    nowFn,
  });
  registerSellerOrders(
    app,
    options.pool,
    options.authTokenPepper,
    nowFn,
    new SellerOrders(
      options.pool,
      settings,
      new RefundService(options.pool, options.paymentGateway, nowFn),
      nowFn,
    ),
  );
  registerShopRoutes(app, { pool: options.pool, authTokenPepper: options.authTokenPepper, nowFn });
  registerCatalogueRoutes(app, { pool: options.pool, settings });
  registerProductRoutes(app, {
    pool: options.pool,
    authTokenPepper: options.authTokenPepper,
    nowFn,
  });

  if (options.registerExtraRoutes) {
    options.registerExtraRoutes(app, {
      pool: options.pool,
      settings,
      authTokenPepper: options.authTokenPepper,
      nowFn,
      createRequireApprovedDriver: () =>
        createRequireApprovedDriver(options.pool, options.authTokenPepper, nowFn),
    });
  }

  return app;
}
