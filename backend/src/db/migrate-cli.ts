import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from './migrate.js';
import { createPool } from './pool.js';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations');
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.resolve(here, '../../../supabase/migrations');
  const pool = createPool(databaseUrl);

  try {
    const result = await runMigrations(pool, migrationsDir);
    console.log(
      JSON.stringify({
        event: 'migrations_complete',
        applied: result.applied,
        skipped: result.skipped,
      }),
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
