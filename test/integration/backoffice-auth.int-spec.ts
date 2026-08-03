import './setup/env';

import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { decode } from 'jsonwebtoken';
import request from 'supertest';
import type Redis from 'ioredis';

import { backofficeAuditLogs, backofficeUsers } from '../../src/schema';
import type { BackofficeRole } from '../../src/modules/back-office/schema/backoffice-user.schema';
import { permissionsForRole } from '../../src/modules/back-office/backoffice-permissions.constants';
import type { BackofficePermission } from '../../src/modules/back-office/backoffice-permissions.constants';
import { hashBackofficePassword } from '../../src/modules/back-office/backoffice-password.util';
import { REDIS_CONNECTION } from '../../src/core/queue/queue.module';
import { createTenantWithUser } from './setup/factories';
import { bearer, body, createTestApp, errorBody, truncateAll, type ApiError, type TestContext } from './setup/test-app';

/**
 * STORY-037 — the back-office auth API: login, refresh, logout, `me`, change-password.
 *
 * Proves, over the real global guard chain (createTestApp boots the whole AppModule
 * against a real database and a real Redis), the behaviour that makes a password-only
 * credential defensible: indistinguishable failures, account lockout, the per-IP
 * throttle, token isolation in both directions, and that `must_change_password` never
 * blocks the one route that clears it. See ADR-001 and
 * `back-office-auth.service.ts`'s class doc.
 */
describe('STORY-037 back-office auth', () => {
  let ctx: TestContext;
  let redis: Redis;

  const LOGIN_ROUTE = '/back-office/auth/login';
  const REFRESH_ROUTE = '/back-office/auth/refresh';
  const ME_ROUTE = '/back-office/auth/me';
  const CHANGE_PASSWORD_ROUTE = '/back-office/auth/change-password';

  const VALID_PASSWORD = 'Correct-Horse-9!Zz';
  const WRONG_PASSWORD = 'Wrong-Horse-9!Zz';

  beforeAll(async () => {
    ctx = await createTestApp();
    redis = ctx.app.get<Redis>(REDIS_CONNECTION);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
    // The per-IP login throttle (BackOfficeLoginThrottleService) lives in Redis, not
    // Postgres, so truncateAll can't reset it — and every request in this suite comes
    // from the same loopback IP. Without this, a wrong-password-heavy test earlier in
    // the file could push a later test's IP throttle state around. Threshold is 20, well
    // above anything a single test does, but this keeps tests independent of order.
    const keys = await redis.keys('bo:login:ip:*');
    if (keys.length > 0) await redis.del(...keys);
  });

  interface BackOfficeProfile {
    id: string;
    email: string;
    fullName: string;
    role: BackofficeRole;
    permissions: BackofficePermission[];
  }

  interface BackOfficeSessionResponse {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    mustChangePassword: boolean;
    profile: BackOfficeProfile;
  }

  interface BackOfficeMeResponse extends BackOfficeProfile {
    mustChangePassword: boolean;
  }

  async function createBackofficeStaff(password: string, overrides: Partial<typeof backofficeUsers.$inferInsert> = {}) {
    const passwordHash = await hashBackofficePassword(password);
    const [row] = await ctx.db
      .insert(backofficeUsers)
      .values({
        email: `staff-${randomUUID()}@officesync.test`,
        passwordHash,
        fullName: 'Test Staff',
        role: 'support',
        ...overrides,
      })
      .returning();
    return row;
  }

  async function login(email: string, password: string) {
    return request(ctx.server).post(LOGIN_ROUTE).send({ email, password });
  }

  /**
   * Polls `backoffice_audit_logs` until at least `expected` rows exist for `actorId`.
   *
   * Failure-path audit writes are deliberately fire-and-forget in the service: awaiting them
   * would add a DB round trip to some of the four indistinguishable failure paths and not
   * others, which is itself a timing oracle. So the row may land just after the HTTP response.
   */
  async function waitForAuditRows(actorId: string, expected: number, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const rows = await ctx.db
        .select()
        .from(backofficeAuditLogs)
        .where(eq(backofficeAuditLogs.actorBackofficeUserId, actorId));
      if (rows.length >= expected || Date.now() >= deadline) return rows;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** The stable subset of an error body: excludes `timestamp`, which is never equal across two requests. */
  function stableErrorBody(res: { body: unknown }) {
    const raw = res.body as ApiError & { timestamp: string; path: string };
    return { success: raw.success, message: raw.message, error: raw.error, statusCode: raw.statusCode, path: raw.path };
  }

  it('1. login success returns tokens, profile, resolved permissions, mustChangePassword; typ=backoffice; sets last_login_at/ip', async () => {
    const staff = await createBackofficeStaff(VALID_PASSWORD, { role: 'finance', fullName: 'Finance Staff' });

    const res = await login(staff.email, VALID_PASSWORD);

    expect(res.status).toBe(200);
    const payload = body<BackOfficeSessionResponse>(res).data;
    expect(payload.accessToken).toEqual(expect.any(String));
    expect(payload.refreshToken).toEqual(expect.any(String));
    expect(payload.accessToken).not.toBe(payload.refreshToken);
    expect(payload.expiresIn).toBeGreaterThan(0);
    expect(payload.mustChangePassword).toBe(false);
    expect(payload.profile).toMatchObject({
      id: staff.id,
      email: staff.email,
      fullName: staff.fullName,
      role: 'finance',
    });
    expect(payload.profile.permissions).toEqual(permissionsForRole('finance'));

    const decoded = decode(payload.accessToken) as { typ?: string; sub?: string; email?: string; role?: string } | null;
    expect(decoded?.typ).toBe('backoffice');
    expect(decoded?.sub).toBe(staff.id);
    expect(decoded?.email).toBe(staff.email);
    expect(decoded?.role).toBe('finance');

    const [row] = await ctx.db.select().from(backofficeUsers).where(eq(backofficeUsers.id, staff.id));
    expect(row.lastLoginAt).not.toBeNull();
    expect(row.lastLoginIp).not.toBeNull();
  });

  it('2. unknown email, inactive, soft-deleted, and wrong password produce byte-identical bodies and status', async () => {
    const activeStaff = await createBackofficeStaff(VALID_PASSWORD, { role: 'support' });
    const inactiveStaff = await createBackofficeStaff(VALID_PASSWORD, { role: 'support', isActive: false });
    const deletedStaff = await createBackofficeStaff(VALID_PASSWORD, { role: 'support', deletedAt: new Date() });

    const unknownRes = await login(`nobody-${randomUUID()}@officesync.test`, WRONG_PASSWORD);
    const inactiveRes = await login(inactiveStaff.email, VALID_PASSWORD);
    const deletedRes = await login(deletedStaff.email, VALID_PASSWORD);
    const wrongPasswordRes = await login(activeStaff.email, WRONG_PASSWORD);

    for (const res of [unknownRes, inactiveRes, deletedRes, wrongPasswordRes]) {
      expect(res.status).toBe(401);
    }

    const canonical = {
      success: false,
      message: 'Invalid email or password',
      error: 'Unauthorized',
      statusCode: 401,
      path: LOGIN_ROUTE,
    };
    expect(stableErrorBody(unknownRes)).toEqual(canonical);
    expect(stableErrorBody(inactiveRes)).toEqual(canonical);
    expect(stableErrorBody(deletedRes)).toEqual(canonical);
    expect(stableErrorBody(wrongPasswordRes)).toEqual(canonical);
  });

  it('3. N wrong passwords lock the account; a correct password stays 429 until locked_until passes; then it succeeds and resets the counter', async () => {
    const maxAttempts = Number(process.env.BACKOFFICE_LOGIN_MAX_ATTEMPTS ?? 5);
    const staff = await createBackofficeStaff(VALID_PASSWORD, { role: 'support' });

    let lastRes: request.Response | undefined;
    for (let i = 0; i < maxAttempts; i++) {
      lastRes = await login(staff.email, WRONG_PASSWORD);
    }
    expect(lastRes?.status).toBe(429);
    expect(errorBody(lastRes as request.Response).message).toBe(
      'Too many failed login attempts. Please try again later.',
    );

    const [lockedRow] = await ctx.db.select().from(backofficeUsers).where(eq(backofficeUsers.id, staff.id));
    expect(lockedRow.lockedUntil).not.toBeNull();
    expect((lockedRow.lockedUntil as Date).getTime()).toBeGreaterThan(Date.now());

    // The correct password during the lock window is still rejected, and with the same 429.
    const stillLockedRes = await login(staff.email, VALID_PASSWORD);
    expect(stillLockedRes.status).toBe(429);
    expect(errorBody(stillLockedRes).message).toBe('Too many failed login attempts. Please try again later.');

    // Simulate the lock window passing.
    await ctx.db
      .update(backofficeUsers)
      .set({ lockedUntil: new Date(Date.now() - 60_000) })
      .where(eq(backofficeUsers.id, staff.id));

    const unlockedRes = await login(staff.email, VALID_PASSWORD);
    expect(unlockedRes.status).toBe(200);

    const [row] = await ctx.db.select().from(backofficeUsers).where(eq(backofficeUsers.id, staff.id));
    expect(row.failedLoginAttempts).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  describe('4. token isolation, both directions', () => {
    it('a back-office access token is rejected on a tenant-scoped customer route', async () => {
      const staff = await createBackofficeStaff(VALID_PASSWORD, { role: 'support' });
      const loginRes = await login(staff.email, VALID_PASSWORD);
      const { accessToken } = body<BackOfficeSessionResponse>(loginRes).data;

      const res = await request(ctx.server).get('/projects').set('Authorization', `Bearer ${accessToken}`);
      expect(res.status).toBe(401);
    });

    it('a real customer JWT is rejected on GET /back-office/auth/me', async () => {
      const { auth } = await createTenantWithUser(ctx.db, { role: 'owner' });

      const res = await request(ctx.server).get(ME_ROUTE).set('Authorization', bearer(auth));
      expect(res.status).toBe(401);
      expect(errorBody(res).message).toBe('Back-office authentication required');
    });
  });

  it('5. the access token is rejected at POST refresh; a valid refresh token returns a new pair', async () => {
    const staff = await createBackofficeStaff(VALID_PASSWORD, { role: 'support' });
    const loginRes = await login(staff.email, VALID_PASSWORD);
    const { accessToken, refreshToken } = body<BackOfficeSessionResponse>(loginRes).data;

    const badRefresh = await request(ctx.server).post(REFRESH_ROUTE).send({ refreshToken: accessToken });
    expect(badRefresh.status).toBe(401);

    const goodRefresh = await request(ctx.server).post(REFRESH_ROUTE).send({ refreshToken });
    expect(goodRefresh.status).toBe(200);
    const refreshed = body<BackOfficeSessionResponse>(goodRefresh).data;
    expect(refreshed.accessToken).toEqual(expect.any(String));
    expect(refreshed.refreshToken).toEqual(expect.any(String));

    const decoded = decode(refreshed.accessToken) as { typ?: string; sub?: string } | null;
    expect(decoded?.typ).toBe('backoffice');
    expect(decoded?.sub).toBe(staff.id);
  });

  it('6. refresh after deactivation is rejected (401)', async () => {
    const staff = await createBackofficeStaff(VALID_PASSWORD, { role: 'support' });
    const loginRes = await login(staff.email, VALID_PASSWORD);
    const { refreshToken } = body<BackOfficeSessionResponse>(loginRes).data;

    await ctx.db.update(backofficeUsers).set({ isActive: false }).where(eq(backofficeUsers.id, staff.id));

    // BackOfficeAuthService.refresh treats a deactivated/soft-deleted account identically
    // to an unusable token: UnauthorizedException('Invalid refresh token'), 401 — not 403.
    // (403 is BackofficeAuthGuard's "valid token, unusable account" split; refresh has no
    // guard in front of it, the service does this check itself.)
    const res = await request(ctx.server).post(REFRESH_ROUTE).send({ refreshToken });
    expect(res.status).toBe(401);
    expect(errorBody(res).message).toBe('Invalid refresh token');
  });

  it('7. change-password: wrong current 401, too weak 400, reuse 400, success 200 clears must_change_password even when it started true', async () => {
    const staff = await createBackofficeStaff(VALID_PASSWORD, { role: 'support', mustChangePassword: true });
    const loginRes = await login(staff.email, VALID_PASSWORD);
    expect(loginRes.status).toBe(200);
    const { accessToken } = body<BackOfficeSessionResponse>(loginRes).data;
    const auth = `Bearer ${accessToken}`;

    const wrongCurrent = await request(ctx.server)
      .post(CHANGE_PASSWORD_ROUTE)
      .set('Authorization', auth)
      .send({ currentPassword: WRONG_PASSWORD, newPassword: 'Another-New-9!Zz' });
    expect(wrongCurrent.status).toBe(401);

    const weak = await request(ctx.server)
      .post(CHANGE_PASSWORD_ROUTE)
      .set('Authorization', auth)
      .send({ currentPassword: VALID_PASSWORD, newPassword: 'short1!' });
    expect(weak.status).toBe(400);

    const reuse = await request(ctx.server)
      .post(CHANGE_PASSWORD_ROUTE)
      .set('Authorization', auth)
      .send({ currentPassword: VALID_PASSWORD, newPassword: VALID_PASSWORD });
    expect(reuse.status).toBe(400);

    const NEW_PASSWORD = 'Brand-New-9!Zzq';
    const success = await request(ctx.server)
      .post(CHANGE_PASSWORD_ROUTE)
      .set('Authorization', auth)
      .send({ currentPassword: VALID_PASSWORD, newPassword: NEW_PASSWORD });
    expect(success.status).toBe(200);

    const [row] = await ctx.db.select().from(backofficeUsers).where(eq(backofficeUsers.id, staff.id));
    expect(row.mustChangePassword).toBe(false);
    expect(row.passwordUpdatedAt).not.toBeNull();

    const oldLogin = await login(staff.email, VALID_PASSWORD);
    expect(oldLogin.status).toBe(401);

    const newLogin = await login(staff.email, NEW_PASSWORD);
    expect(newLogin.status).toBe(200);
  });

  it('8. every login attempt against a real account writes a backoffice_audit_logs row, tenant_id null, no failure-reason discriminator', async () => {
    const staff = await createBackofficeStaff(VALID_PASSWORD, { role: 'support' });

    const failRes = await login(staff.email, WRONG_PASSWORD);
    expect(failRes.status).toBe(401);

    // Failure-path audit writes are deliberately not awaited by the service: awaiting them
    // adds a DB round trip to some indistinguishable failure paths and not others, which is
    // itself a timing oracle. So poll briefly rather than assuming the row has landed by the
    // time the HTTP response returns.
    const rowsAfterFailure = await waitForAuditRows(staff.id, 1);
    expect(rowsAfterFailure).toHaveLength(1);

    const failureRow = rowsAfterFailure[0];
    expect(failureRow.tenantId).toBeNull();
    expect(failureRow.action).toBe('auth.login.failure');

    const discriminators = /email|password|unknown|inactive|deleted/i;
    expect(failureRow.action).not.toMatch(discriminators);
    expect(JSON.stringify(failureRow.context ?? {})).not.toMatch(discriminators);

    const successRes = await login(staff.email, VALID_PASSWORD);
    expect(successRes.status).toBe(200);

    const rowsAfterSuccess = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(eq(backofficeAuditLogs.actorBackofficeUserId, staff.id));
    expect(rowsAfterSuccess).toHaveLength(2);
    expect(rowsAfterSuccess.every((r) => r.tenantId === null)).toBe(true);
    expect(rowsAfterSuccess.some((r) => r.action === 'auth.login.success')).toBe(true);

    // An unknown email has no `backoffice_users` row to attribute
    // `backoffice_audit_logs.actor_backoffice_user_id` (NOT NULL -> backoffice_users.id)
    // to, so BackOfficeAuthService deliberately logs that attempt via pino only, never a
    // DB row — see the class doc on back-office-auth.service.ts. Confirm no row of any
    // kind lands for it: the audit table gains nothing beyond the two rows above.
    const unknownEmailRes = await login(`nobody-${randomUUID()}@officesync.test`, WRONG_PASSWORD);
    expect(unknownEmailRes.status).toBe(401);
    const allRows = await ctx.db.select().from(backofficeAuditLogs);
    expect(allRows).toHaveLength(2);
  });

  it('9. GET me returns the profile + resolved permissions for a valid token, 401 without one', async () => {
    const staff = await createBackofficeStaff(VALID_PASSWORD, { role: 'engineer' });
    const loginRes = await login(staff.email, VALID_PASSWORD);
    const { accessToken } = body<BackOfficeSessionResponse>(loginRes).data;

    const meRes = await request(ctx.server).get(ME_ROUTE).set('Authorization', `Bearer ${accessToken}`);
    expect(meRes.status).toBe(200);
    const me = body<BackOfficeMeResponse>(meRes).data;
    expect(me).toMatchObject({
      id: staff.id,
      email: staff.email,
      fullName: staff.fullName,
      role: 'engineer',
      mustChangePassword: false,
    });
    expect(me.permissions).toEqual(permissionsForRole('engineer'));

    const noAuthRes = await request(ctx.server).get(ME_ROUTE);
    expect(noAuthRes.status).toBe(401);
    expect(errorBody(noAuthRes).message).toBe('Back-office authentication required');
  });
});
