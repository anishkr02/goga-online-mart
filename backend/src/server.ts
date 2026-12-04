import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const pool = createPool(env.DATABASE_URL);

  const app = await buildApp({
    pool,
    corsOrigin: env.CORS_ORIGIN,
    otpPepper: env.OTP_PEPPER,
    authTokenPepper: env.AUTH_TOKEN_PEPPER,
    trustProxy: env.TRUST_PROXY,
    appBaseUrl: env.APP_BASE_URL,
    logLevel: env.LOG_LEVEL,
  });

  const shutdown = async (): Promise<void> => {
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
