import { ConfigService } from '@nestjs/config';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, PoolConfig } from 'pg';
import * as schema from '../schema';
import { Logger } from 'nestjs-pino';

export type Database = NodePgDatabase<typeof schema>;

/**
 * A transaction handle, exactly as drizzle passes it to `db.transaction(cb)`.
 * Derived from Database so it stays correct if the client type changes.
 */
export type DbTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Whatever a query should run against: the pooled client, or an open
 * transaction when the caller is composing several writes.
 *
 * Service methods that may participate in a caller's transaction take an
 * optional `tx` and resolve it with `tx ?? this.db`.
 */
export type DbExecutor = Database | DbTransaction;

/**
 * Creates a Drizzle client with PostgreSQL connection pool
 * Includes connection pooling, SSL support, and error handling
 */
export const createDrizzleClient = (config: ConfigService, logger?: Logger): Database => {
  // Coerce DB_SSL ourselves: the Nest app validates it to a boolean, but standalone
  // consumers (e.g. the backfill CLI) pass a bare ConfigService that returns the raw
  // string, and the string "false" is truthy. Treat only true/"true" as enabled.
  const dbSsl = config.get<boolean | string>('DB_SSL', false);
  const sslEnabled = dbSsl === true || dbSsl === 'true';

  const poolConfig: PoolConfig = {
    host: config.getOrThrow<string>('DB_HOST'),
    port: config.getOrThrow<number>('DB_PORT'),
    user: config.getOrThrow<string>('DB_USER'),
    password: config.getOrThrow<string>('DB_PASSWORD'),
    database: config.getOrThrow<string>('DB_NAME'),
    min: config.get<number>('DB_POOL_MIN', 2),
    max: config.get<number>('DB_POOL_MAX', 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl: sslEnabled ? { rejectUnauthorized: false } : false,
  };

  const pool = new Pool(poolConfig);

  // Handle pool errors
  pool.on('error', (err) => {
    if (logger) {
      logger.error('Unexpected database pool error', err);
    } else {
      console.error('Unexpected database pool error', err);
    }
  });

  pool.on('connect', () => {
    if (logger) {
      logger.log('New database connection established');
    }
  });

  pool.on('remove', () => {
    if (logger) {
      logger.log('Database connection removed from pool');
    }
  });

  // Test connection
  pool
    .connect()
    .then((client) => {
      const message = `Database connected successfully: ${poolConfig.database}@${poolConfig.host}:${poolConfig.port}`;
      if (logger) {
        logger.log(message);
      } else {
        console.log(message);
      }
      client.release();
    })
    .catch((err) => {
      const message = 'Failed to connect to database';
      if (logger) {
        logger.error(message, err);
      } else {
        console.error(message, err);
      }
      throw err;
    });

  return drizzle(pool, { schema });
};

/**
 * Database configuration for dependency injection
 */
export const databaseConfig = () => ({
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT || '5432', 10),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  ssl: process.env.DB_SSL === 'true',
  poolMin: parseInt(process.env.DB_POOL_MIN || '2', 10),
  poolMax: parseInt(process.env.DB_POOL_MAX || '10', 10),
});
