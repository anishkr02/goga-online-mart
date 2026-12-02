import { Pool, type PoolConfig } from 'pg';

/**
 * Create a configured PostgreSQL connection pool.
 */
export function createPool(connectionString: string, extra?: Omit<PoolConfig, 'connectionString'>): Pool {
  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...extra,
  });
}
