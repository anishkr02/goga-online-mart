import {recoverReturns} from './services/recovery.js';
import {dispatch} from './services/dispatch.js';
import { SellerOrders } from './services/seller-orders.js';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';
import { configuredGateway } from './services/payment-provider.js';
import { PaymentService } from './services/payments.js';
import { RefundService } from './services/refunds.js';
import { SettingsService } from './services/settings.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const pool = createPool(env.DATABASE_URL);
  if (env.NODE_ENV === 'production' && env.ALLOW_MOCK_MESSAGING)
    console.warn('WARNING: production is running with mock SMS and email. One-time codes will not be delivered to users.');

  const paymentGateway = configuredGateway(env);

  // Only the TypeScript development entry point loads the local documentation tools.
  const registerDocumentation = env.NODE_ENV === 'development' && import.meta.url.endsWith('.ts')
    ? (await import(new URL('../openapi/ui.ts', import.meta.url).href)).registerDocumentation
    : undefined;
  const app = await buildApp({
    registerDocumentation,
    adminTotpKey: env.ADMIN_TOTP_KEY,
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
      .then(() => sellers.sweep())
      .then(() => recoverReturns(pool))
      .then(() => refunds.processRefunds())
      .catch((err) => app.log.error({ err }, 'Payment sweep failed'))
      .finally(() => {
        sweeping = false;
      });
  }, 30_000);

  let running=false;
  const trips=setInterval(async()=>{
    if(running)return;
    running=true;
    try{await dispatch(pool)}catch(err){app.log.error({err},"Dispatch failed")}finally{running=false}
  },3000);
  const shutdown = async (): Promise<void> => {
    clearInterval(sweep);
    clearInterval(trips);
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
