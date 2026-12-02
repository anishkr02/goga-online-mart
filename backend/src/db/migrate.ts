import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function hasExplicitTransactionWrapper(sql: string): boolean {
  const withoutComments = sql
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();
  return /^BEGIN\s*;/i.test(withoutComments);
}

/**
 * Apply all `.sql` files in `migrationsDir` in lexicographical order.
 * Records applied filenames and SHA-256 checksums in `"schema_migrations"`.
 */
export async function runMigrations(
  pool: Pool,
  migrationsDir: string,
): Promise<MigrationResult> {
  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const client = await pool.connect();
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS "schema_migrations" (
        "filename"   text PRIMARY KEY,
        "checksum"   text NOT NULL,
        "applied_at" timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE "schema_migrations" ENABLE ROW LEVEL SECURITY;
    `);

    const existingResult = await client.query<{ filename: string; checksum: string }>(
      'SELECT "filename", "checksum" FROM "schema_migrations" ORDER BY "filename" ASC',
    );
    const existingMap = new Map<string, string>(
      existingResult.rows.map((row) => [row.filename, row.checksum]),
    );

    for (const filename of files) {
      const fullPath = path.join(migrationsDir, filename);
      const rawSql = await fs.readFile(fullPath, 'utf8');
      const checksum = sha256(rawSql);

      const previousChecksum = existingMap.get(filename);
      if (previousChecksum !== undefined) {
        if (previousChecksum !== checksum) {
          throw new Error(
            `Migration checksum mismatch for "${filename}": expected ${previousChecksum}, got ${checksum}`,
          );
        }
        skipped.push(filename);
        continue;
      }

      const selfWrapped = hasExplicitTransactionWrapper(rawSql);
      if (selfWrapped) {
        try {
          await client.query(rawSql);
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
        await client.query(
          'INSERT INTO "schema_migrations" ("filename", "checksum") VALUES ($1, $2)',
          [filename, checksum],
        );
      } else {
        await client.query('BEGIN');
        try {
          await client.query(rawSql);
          await client.query(
            'INSERT INTO "schema_migrations" ("filename", "checksum") VALUES ($1, $2)',
            [filename, checksum],
          );
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      }

      applied.push(filename);
    }

    return { applied, skipped };
  } finally {
    client.release();
  }
}
