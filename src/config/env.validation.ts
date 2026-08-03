import { z } from 'zod';

/**
 * Environment validation schema using Zod
 * Ensures all required environment variables are present and valid
 */
const baseEnvSchema = z.object({
  // App Configuration
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.string().transform(Number).pipe(z.number().min(1).max(65535)),
  APP_NAME: z.string().default('OfficeSync API'),
  APP_VERSION: z.string().default('0.0.1'),

  // Frontend / Client URL
  CLIENT_URL: z.string().url('CLIENT_URL must be a valid URL'),

  // Backend / API URL (used for local file storage URLs)
  API_URL: z.string().url('API_URL must be a valid URL'),

  // Security
  CORS_ORIGIN: z.string().default('*'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('1d'),
  JWT_REFRESH_SECRET: z.string().optional(),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  TOKEN_ENCRYPTION_SECRET: z.string().min(32, 'TOKEN_ENCRYPTION_SECRET must be at least 32 characters'),

  // Back-office (EPIC-06)
  // Optional, not required: EPIC-06 must be purely additive to the customer application,
  // and a newly-required secret would fail `envSchema.parse()` at boot on every existing
  // deployment. When it is absent the back office is unavailable (BackofficeAuthGuard
  // returns 503) while the rest of the API runs unchanged — unconfigured, never open.
  // Must differ from JWT_SECRET; STORY-037 adds the boot assertion for that.
  BACKOFFICE_JWT_SECRET: z.string().min(32, 'BACKOFFICE_JWT_SECRET must be at least 32 characters').optional(),
  // Format-validated, not a bare string. `parseExpiresToSeconds` only understands
  // `<digits><s|m|h|d>`; anything else silently mis-parses — `1w` becomes 1 *second*, `8 hours`
  // becomes 8 seconds, and a trailing space yields NaN, which makes jsonwebtoken throw *after*
  // the password was verified and `last_login_at` written (a 500 on a valid login).
  BACKOFFICE_JWT_EXPIRES_IN: z
    .string()
    .regex(/^\d+[smhd]$/, 'BACKOFFICE_JWT_EXPIRES_IN must look like 30s, 15m, 8h or 1d')
    .default('8h'),
  // Same reasoning as BACKOFFICE_JWT_SECRET above: optional so an unconfigured deployment
  // fails closed (503) rather than failing to boot. Must differ from JWT_REFRESH_SECRET and
  // from BACKOFFICE_JWT_SECRET; STORY-037 adds the boot assertion for that.
  BACKOFFICE_REFRESH_SECRET: z.string().min(32, 'BACKOFFICE_REFRESH_SECRET must be at least 32 characters').optional(),
  BACKOFFICE_REFRESH_EXPIRES_IN: z
    .string()
    .regex(/^\d+[smhd]$/, 'BACKOFFICE_REFRESH_EXPIRES_IN must look like 30s, 15m, 8h or 1d')
    .default('1d'),
  BACKOFFICE_LOGIN_MAX_ATTEMPTS: z.string().default('5').transform(Number).pipe(z.number().min(1)),
  BACKOFFICE_LOCK_MINUTES: z.string().default('15').transform(Number).pipe(z.number().min(1)),

  // Logging
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  ENABLE_SWAGGER: z
    .string()
    .default('true')
    .transform((val) => val === 'true'),

  // Database
  DB_PROVIDER: z.enum(['postgresql']).default('postgresql'),
  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.string().transform(Number).pipe(z.number().min(1).max(65535)),
  DB_USER: z.string().min(1, 'DB_USER is required'),
  DB_PASSWORD: z.string().min(1, 'DB_PASSWORD is required'),
  DB_NAME: z.string().min(1, 'DB_NAME is required'),
  DB_SSL: z
    .string()
    .default('false')
    .transform((val) => val === 'true'),
  DB_POOL_MIN: z.string().default('2').transform(Number).pipe(z.number().min(0)),
  DB_POOL_MAX: z.string().default('10').transform(Number).pipe(z.number().min(1)),

  // Redis (for cache, queue, WebSockets)
  REDIS_HOST: z.string().default('localhost'),
  REDIS_PORT: z.string().default('6379').transform(Number).pipe(z.number().min(1).max(65535)),
  REDIS_PASSWORD: z.string().optional(),
  REDIS_DB: z.string().default('0').transform(Number).pipe(z.number().min(0)),

  // Microsoft Identity Platform
  MS_CLIENT_ID: z.string().min(1, 'MS_CLIENT_ID is required'),
  MS_TENANT_ID: z.string().min(1, 'MS_TENANT_ID is required (or use "common" for multi-tenant)').default('common'),
  MS_CLIENT_SECRET: z.string().min(1, 'MS_CLIENT_SECRET is required'),
  MS_REDIRECT_URI: z.string().url('MS_REDIRECT_URI must be a valid URL'),
  MS_INTEGRATION_REDIRECT_URI: z.string().url('MS_INTEGRATION_REDIRECT_URI must be a valid URL'),
  MS_GRAPH_API_ENDPOINT: z.string().url().default('https://graph.microsoft.com/v1.0'),

  // Storage Configuration
  STORAGE_MODE: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_BASE_PATH: z.string().default('./public/uploads'),
  STORAGE_MAX_FILE_SIZE: z.string().default('104857600').transform(Number).pipe(z.number().min(1)), // 100MB default
  STORAGE_ALLOWED_MIME_TYPES: z.string().optional(), // Comma-separated list, optional

  // S3-compatible storage (when STORAGE_MODE=s3)
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_USE_PATH_STYLE: z
    .string()
    .default('false')
    .transform((val) => val === 'true'),

  // Stripe (Billing)
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),

  // BullMQ / Queue
  QUEUE_REDIS_HOST: z.string().optional(), // Defaults to REDIS_HOST if not provided
  QUEUE_REDIS_PORT: z.string().transform(Number).pipe(z.number().min(1).max(65535)).optional(),

  // WebSocket
  WS_CORS_ORIGIN: z.string().optional(), // Defaults to CORS_ORIGIN if not provided

  // Email configuration
  EMAIL_DRIVER: z.enum(['smtp', 'api']).default('smtp'),
  EMAIL_MODE: z.enum(['sandbox', 'production']).default('sandbox'),
  EMAIL_FROM: z.string().email('EMAIL_FROM must be a valid email address'),

  // SMTP settings (required when EMAIL_DRIVER=smtp)
  EMAIL_HOST: z.string().optional(),
  EMAIL_PORT: z.string().transform(Number).pipe(z.number().min(1).max(65535)).optional(),
  EMAIL_USERNAME: z.string().optional(),
  EMAIL_PASSWORD: z.string().optional(),

  // API settings (required when EMAIL_DRIVER=api)
  EMAIL_API_ENDPOINT: z.string().url().optional(),
  EMAIL_API_KEY: z.string().optional(),

  // Rate Limiting
  RATE_LIMIT_TTL: z.string().default('60').transform(Number).pipe(z.number().min(1)),
  RATE_LIMIT_MAX: z.string().default('100').transform(Number).pipe(z.number().min(1)),

  // Feature Flags
  ENABLE_RLS: z
    .string()
    .default('true')
    .transform((val) => val === 'true'),
  ENABLE_AUDIT_LOGS: z
    .string()
    .default('true')
    .transform((val) => val === 'true'),
});

/**
 * Back-office secrets must be distinct from their customer-facing counterparts (and from each
 * other). ADR-001's first isolation layer between the customer and back-office identity systems
 * is "different signing secrets, so a token from one surface does not even verify on the other" —
 * the `typ` claim check in JwtStrategy/BackofficeAuthGuard is only the second layer. A collision
 * here would silently drop that first layer, so it must fail the boot, not just log a warning.
 *
 * The *absence* of a back-office secret is still tolerated (BACKOFFICE_JWT_SECRET /
 * BACKOFFICE_REFRESH_SECRET are optional — see the comments above): an unconfigured back office
 * fails closed with 503. Only a *collision* between configured secrets is fatal.
 */
/**
 * All four signing secrets, compared **pairwise** rather than only against their obvious
 * counterparts. Checking just BO-access↔JWT_SECRET and BO-refresh↔JWT_REFRESH_SECRET leaves
 * the cross pairs open, and those are not harmless: with
 * `BACKOFFICE_JWT_SECRET === JWT_REFRESH_SECRET`, a customer *refresh* token passes
 * signature verification inside `BackofficeAuthGuard`, and only the `typ` claim — ADR-001's
 * declared *second* layer — stands between it and a staff session.
 */
// Back-office keys first, so a collision message always names the variable the operator
// should actually change rather than the customer secret that was there first.
const SIGNING_SECRET_KEYS = [
  'BACKOFFICE_JWT_SECRET',
  'BACKOFFICE_REFRESH_SECRET',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
] as const;

export const envSchema = baseEnvSchema.superRefine((config, ctx) => {
  for (let i = 0; i < SIGNING_SECRET_KEYS.length; i++) {
    for (let j = i + 1; j < SIGNING_SECRET_KEYS.length; j++) {
      const a = SIGNING_SECRET_KEYS[i];
      const b = SIGNING_SECRET_KEYS[j];
      const valueA = config[a];
      const valueB = config[b];
      if (valueA && valueB && valueA === valueB) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${a} must not equal ${b} (ADR-001 requires isolated signing secrets)`,
          path: [a],
        });
      }
    }
  }
});

export type EnvironmentVariables = z.infer<typeof envSchema>;

/**
 * Validates environment variables using Zod schema
 * @throws {Error} if validation fails
 */
export function validateEnvironment(config: Record<string, unknown>): EnvironmentVariables {
  try {
    return envSchema.parse(config);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const errorMessages = error.issues.map((err) => `${err.path.join('.')}: ${err.message}`);
      throw new Error(`Environment validation failed:\n${errorMessages.join('\n')}`);
    }
    throw error;
  }
}
