import { Pool, type PoolConfig } from 'pg';

export interface CreatePoolOptions extends Omit<PoolConfig, 'connectionString'> {
  onError?: (err: Error) => void;
}

/**
 * Create a configured PostgreSQL connection pool with an idle-client error handler
 * so background disconnects never crash the process or leak credentials.
 */
export function createPool(connectionString: string, extra?: CreatePoolOptions): Pool {
  const { onError, ...poolConfig } = extra ?? {};
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...poolConfig,
  });

  pool.on('error', (err) => {
    if (onError) {
      onError(err);
      return;
    }
    const code = (err as Error & { code?: string }).code;
    const message = code
      ? `PostgreSQL pool idle client error (${code})`
      : 'PostgreSQL pool idle client error';
    console.error(message);
  });

  return pool;
}
