/**
 * Environment bootstrap for integration tests.
 *
 * Import this before anything that pulls in AppModule. ConfigModule reads
 * process.env at boot and its dotenv loader never overwrites a key that is
 * already set, so the overrides at the bottom of this file win over .env.
 *
 * dotenv is not directly resolvable under pnpm's strict node_modules (it is a
 * transitive dependency of @nestjs/config), hence the small parser below rather
 * than a new dependency.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

/** Throwaway database, dropped and recreated on every test run. */
export const TEST_DB_NAME = 'officesync_test';

const ENV_FILE = resolve(__dirname, '../../../.env');

function loadEnvFile(file: string): void {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`Integration tests need ${file}. Copy .env.example and fill it in.`);
  }

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;

    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();

    const quoted = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
    if (quoted) value = value.slice(1, -1);

    // Ambient shell vars win over .env, matching dotenv.
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(ENV_FILE);

// Overrides — set last so they beat both .env and ConfigModule.
process.env.NODE_ENV = 'test';
process.env.DB_NAME = TEST_DB_NAME;
process.env.LOG_LEVEL = 'error';
process.env.ENABLE_SWAGGER = 'false';
// BACKOFFICE_JWT_SECRET (EPIC-06) is optional in envSchema — absent, the back office
// returns 503 rather than taking the API down. Set it here so the integration harness can
// actually exercise the back-office routes instead of asserting against 503.
process.env.BACKOFFICE_JWT_SECRET ??= 'test-backoffice-jwt-secret-min-32-characters-long';
// Deliberately different from BACKOFFICE_JWT_SECRET above (and from JWT_REFRESH_SECRET) —
// envSchema's boot assertion (STORY-037) fails fast on a collision, and refresh-token specs
// need a real, distinct secret to exercise the refresh flow rather than hitting 503.
process.env.BACKOFFICE_REFRESH_SECRET ??= 'test-backoffice-refresh-secret-min-32-characters-long';

/** Connection details for the test database, minus the database name. */
export const testDbCredentials = {
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  user: process.env.DB_USER ?? 'officesync',
  password: process.env.DB_PASSWORD ?? 'officesync',
};
