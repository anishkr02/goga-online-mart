import { SellerOrders } from './services/seller-orders.js';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';
import { MockGateway } from './services/gateway.js';
import { PaymentService } from './services/payments.js';
import { RefundService } from './services/refunds.js';
import { SettingsService } from './services/settings.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const pool = createPool(env.DATABASE_URL);

  // Only the fake gateway exists so far, so it is never enabled in production.
  const paymentGateway =
    env.PAYMENT_WEBHOOK_SECRET && env.NODE_ENV !== 'production'
      ? new MockGateway(env.PAYMENT_WEBHOOK_SECRET)
      : undefined;

  const app = await buildApp({
    googleRoutesApiKey: env.GOOGLE_ROUTES_API_KEY,
    paymentGateway,
    pool,
    corsOrigin: env.CORS_ORIGIN,
    otpPepper: env.OTP_PEPPER,
    authTokenPepper: env.AUTH_TOKEN_PEPPER,
    trustProxy: env.TRUST_PROXY,
    appBaseUrl: env.APP_BASE_URL,
    logLevel: env.LOG_LEVEL,
  });

  const payments = new PaymentService(pool, new SettingsService(pool), paymentGateway);
  const refunds = new RefundService(pool, paymentGateway);
  const sellers = new SellerOrders(pool, new SettingsService(pool), refunds);
  let sweeping = false;
  const sweep = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    payments
      .cancelUnpaidOrders()
      .then(() => refunds.processRefunds())
      .then(() => sellers.sweep())
      .catch((err) => app.log.error({ err }, 'Payment sweep failed'))
      .finally(() => {
        sweeping = false;
      });
  }, 30_000);

  const shutdown = async (): Promise<void> => {
    clearInterval(sweep);
    await app.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await app.listen({ port: env.PORT, host: env.HOST });
}

main().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
