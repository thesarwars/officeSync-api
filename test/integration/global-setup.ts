import './setup/env';

import { resolve } from 'path';
import { Client, Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import { TEST_DB_NAME, testDbCredentials } from './setup/env';

/**
 * Runs once per `pnpm test:int` invocation.
 *
 * Drops and recreates the test database, then applies the real migrations in
 * drizzle/ — including the activity-log triggers, which several tests depend on
 * firing exactly as they do in production.
 */
export default async function globalSetup(): Promise<void> {
  const admin = new Client({ ...testDbCredentials, database: 'postgres' });
  await admin.connect();
  try {
    // FORCE terminates leftover connections from an interrupted run.
    await admin.query(`DROP DATABASE IF EXISTS "${TEST_DB_NAME}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${TEST_DB_NAME}"`);
  } finally {
    await admin.end();
  }

  const pool = new Pool({ ...testDbCredentials, database: TEST_DB_NAME });
  try {
    await migrate(drizzle(pool), { migrationsFolder: resolve(__dirname, '../../drizzle') });
  } finally {
    await pool.end();
  }
}
