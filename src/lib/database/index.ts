import { env } from '@/env';
import { createLogger } from '@/lib/logger';
import { Pool } from 'pg';

const logger = createLogger('database');

// Create PostgreSQL connection pool
export const pool = new Pool({
  connectionString: env.POSTGRES_URL,
  max: 20, // Maximum number of clients in the pool
  idleTimeoutMillis: 30000, // Close idle clients after 30 seconds
  connectionTimeoutMillis: 2000, // Return an error after 2 seconds if connection could not be established
});

// Test database connection
export async function testConnection(): Promise<boolean> {
  try {
    const client = await pool.connect();
    await client.query('SELECT NOW()');
    client.release();
    logger.info('PostgreSQL connection successful');
    return true;
  } catch (error) {
    logger.error({ error }, 'PostgreSQL connection failed');
    return false;
  }
}

// Graceful shutdown
export async function closePool(): Promise<void> {
  try {
    await pool.end();
    logger.info('PostgreSQL connection pool closed');
  } catch (error) {
    logger.error({ error }, 'Error closing PostgreSQL connection pool');
  }
}
