import { z } from 'zod';

/**
 * Environment validation schema using Zod
 * Ensures all required environment variables are present and valid
 */
export const envSchema = z.object({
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
