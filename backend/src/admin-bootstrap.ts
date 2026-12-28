import { createInterface } from 'node:readline/promises';
import { CustomerAuthService } from './services/customer-auth.js';
import { SettingsService } from './services/settings.js';
import { z } from 'zod';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';
import { AdminAccess } from './services/admin-access.js';

async function main() {
  const env = loadEnv();
  const [userId, email] = z
    .tuple([z.string().uuid(), z.string().trim().email().max(254).toLowerCase()])
    .parse(process.argv.slice(process.argv[2] === '--verify-sender' ? 3 : 2));
  if (!process.stdout.isTTY) throw new Error('Interactive terminal required');
  const pool = createPool(env.DATABASE_URL);
  try {
    if (process.argv[2] === '--verify-sender') {
      if (!process.stdin.isTTY || !env.ADMIN_TOTP_KEY) throw new Error('Interactive setup required');
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const sender = z.string().regex(/^\+91[6-9]\d{9}$/).parse(
          (await terminal.question('Independently confirm operator identity. Enter actual WhatsApp sender (+91...): ')).trim());
        const code = z.string().regex(/^\d{6}$/).parse(
          (await terminal.question('Challenge from that sender (private terminal only): ')).trim());
        const customer = new CustomerAuthService(pool, new SettingsService(pool, Date.now), env.AUTH_TOKEN_PEPPER, Date.now);
        await customer.verifyFirstOperator(userId, sender, code);
      } finally {
        terminal.close();
      }
    }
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
