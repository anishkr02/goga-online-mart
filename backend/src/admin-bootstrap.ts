import { z } from 'zod';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';
import { AdminAccess } from './services/admin-access.js';

async function main() {
  const env = loadEnv();
  const [userId, email] = z
    .tuple([z.string().uuid(), z.string().trim().email().max(254).toLowerCase()])
    .parse(process.argv.slice(2));
  if (!process.stdout.isTTY) throw new Error('Interactive terminal required');
  const pool = createPool(env.DATABASE_URL);
  try {
    const result = await new AdminAccess(pool, env.AUTH_TOKEN_PEPPER, env.ADMIN_TOTP_KEY).invite(
      null,
      userId,
      email,
      'super',
    );
    console.log(
      'Private one-time invitation. Keep this terminal private and do not share screenshots.',
    );
    console.log(result.token);
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error(
    'Bootstrap refused. Check environment, database, verified user and existing admin accounts.',
  );
  process.exitCode = 1;
});
