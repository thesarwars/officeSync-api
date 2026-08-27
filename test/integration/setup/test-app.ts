import './env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { sign } from 'jsonwebtoken';
import type { Server } from 'http';

import { AppModule } from '../../../src/app.module';
import { DRIZZLE_CLIENT, type Database } from '../../../src/core/db';

/** The JWT payload the app issues; see AuthService.generateTokens. */
export interface TestUserPayload {
  id: string;
  tenantId: string | null;
  email: string;
  displayName: string;
  role: string;
  msUserId: string | null;
}

export interface TestContext {
  app: INestApplication;
  db: Database;
  /** Pass to supertest: `request(ctx.server)`. */
  server: Server;
  close: () => Promise<void>;
}

/**
 * Boots the real AppModule against the test database.
 *
 * Global pipes mirror main.ts so requests validate and transform exactly as
 * they do in production; the global JwtAuthGuard and TenantGuard come from
 * AppModule itself and are deliberately left in place — tenancy behaviour is
 * what most of these tests are asserting.
 *
 * `configure` lets a test override a provider (e.g. swap STRIPE_CLIENT for a
 * stub so it never reaches the network) before the module compiles.
 */
export async function createTestApp(
  configure?: (builder: TestingModuleBuilder) => TestingModuleBuilder,
): Promise<TestContext> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (configure) builder = configure(builder);
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication({ logger: false, rawBody: true });
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidUnknownValues: false }));

  // Bind an ephemeral port rather than just init(): supertest calls listen(0)
  // on the server itself when it is not already listening, and concurrent
  // requests racing that call surface as ECONNRESET. Tests that fire requests
  // in parallel depend on the server being up before the first one lands.
  await app.listen(0);

  const db = app.get<Database>(DRIZZLE_CLIENT);

  return {
    app,
    db,
    server: app.getHttpServer() as Server,
    close: () => app.close(),
  };
}

/**
 * Empties every application table, leaving the schema and the drizzle
 * migration bookkeeping (which lives in its own schema) intact.
 */
export async function truncateAll(db: Database): Promise<void> {
  const result = await db.execute<{ tablename: string }>(
    sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  );

  const tables = result.rows.map((row) => `"public"."${row.tablename}"`);
  if (tables.length === 0) return;

  await db.execute(sql.raw(`TRUNCATE TABLE ${tables.join(', ')} RESTART IDENTITY CASCADE`));
}

/** The envelope TransformInterceptor wraps every successful response in. */
export interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  timestamp: string;
  path: string;
}

/**
 * Typed view of a supertest response body, which is otherwise `any`.
 * Assert on `body<Project[]>(res).data`, not `res.body.data`.
 */
export function body<T>(res: { body: unknown }): ApiEnvelope<T> {
  return res.body as ApiEnvelope<T>;
}

/**
 * Shape HttpExceptionFilter returns for failures. Errors do not go through
 * TransformInterceptor, so they carry no `data` — use this, not `body()`.
 */
export interface ApiError {
  success: false;
  message: string;
  error: string;
  statusCode: number;
  /** Machine-readable code HttpExceptionFilter copies through (LIMIT_PROJECTS, SUBSCRIPTION_EXISTS, …). */
  code?: string;
}

/** Typed view of a failed response body. */
export function errorBody(res: { body: unknown }): ApiError {
  return res.body as ApiError;
}

/** Mints a valid access token for `user`, signed like AuthService does. */
export function accessTokenFor(user: TestUserPayload): string {
  const payload: TestUserPayload = {
    id: user.id,
    tenantId: user.tenantId,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    msUserId: user.msUserId,
  };

  return sign(payload, process.env.JWT_SECRET!, { expiresIn: '1h' });
}

/** `Authorization` header value for `user`. */
export function bearer(user: TestUserPayload): string {
  return `Bearer ${accessTokenFor(user)}`;
}
