import './setup/env';

import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { sign } from 'jsonwebtoken';
import request from 'supertest';

import { backofficeAuditLogs, backofficeUsers, tenants } from '../../src/schema';
import type { BackofficeRole } from '../../src/modules/back-office/schema/backoffice-user.schema';
import { permissionsForRole } from '../../src/modules/back-office/backoffice-permissions.constants';
import type { BackofficePermission } from '../../src/modules/back-office/backoffice-permissions.constants';
import { createTenant, createTenantWithUser, createUser, toPayload } from './setup/factories';
import { bearer, body, createTestApp, errorBody, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-028 — the back-office authority matrix.
 *
 * Proves, over the real global guard chain (createTestApp boots the whole
 * AppModule against a real database), that BackofficeAuthGuard /
 * BackofficePermissionsGuard fully isolate the `backoffice_users` identity
 * from customer sessions. Scenario 2 in particular is the regression test for
 * the original `isOwner` leak: a real, validly-signed customer JWT — for
 * every workspace role, including guest — must never satisfy a back-office
 * route. See ADR-001.
 */
describe('STORY-028 back-office authority matrix', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  /** GET /back-office/billing/me's response shape (see BackOfficeBillingController). */
  interface BackofficeMeResponse {
    id: string;
    email: string;
    fullName: string;
    role: BackofficeRole;
    permissions: BackofficePermission[];
  }

  const ME_ROUTE = '/back-office/billing/me';

  async function createBackofficeUser(overrides: Partial<typeof backofficeUsers.$inferInsert> = {}) {
    const [row] = await ctx.db
      .insert(backofficeUsers)
      .values({
        email: `staff-${randomUUID()}@officesync.test`,
        // Never a real hash — nothing here exercises login, only BackofficeAuthGuard's
        // token + row check.
        passwordHash: 'not-a-real-hash',
        fullName: 'Test Staff',
        role: 'support',
        ...overrides,
      })
      .returning();
    return row;
  }

  /** Signs a token the way BackofficeAuthGuard expects: HS256, BACKOFFICE_JWT_SECRET, typ: 'backoffice'. */
  function backofficeBearer(staffId: string): string {
    const secret = process.env.BACKOFFICE_JWT_SECRET;
    if (!secret) throw new Error('BACKOFFICE_JWT_SECRET is not set for the integration harness');
    const token = sign({ sub: staffId, typ: 'backoffice' }, secret, { expiresIn: '1h' });
    return `Bearer ${token}`;
  }

  it('1. an active staff token gets 200, the correct profile, and the resolved permission list for its role', async () => {
    const staff = await createBackofficeUser({ role: 'finance', fullName: 'Finance Staff' });

    const res = await request(ctx.server).get(ME_ROUTE).set('Authorization', backofficeBearer(staff.id));

    expect(res.status).toBe(200);
    const payload = body<BackofficeMeResponse>(res).data;
    expect(payload).toMatchObject({ id: staff.id, email: staff.email, fullName: staff.fullName, role: 'finance' });
    expect(payload.permissions).toEqual(permissionsForRole('finance'));
  });

  describe('2. a real customer JWT never satisfies the back-office route (regression test for the isOwner leak)', () => {
    it.each(['owner', 'admin', 'manager', 'member'] as const)('workspace role=%s is 401', async (role) => {
      const { auth } = await createTenantWithUser(ctx.db, { role });

      const res = await request(ctx.server).get(ME_ROUTE).set('Authorization', bearer(auth));

      expect(res.status).toBe(401);
      expect(errorBody(res).message).toBe('Back-office authentication required');
    });

    it('workspace role=guest is 401', async () => {
      const tenant = await createTenant(ctx.db);
      const guest = await createUser(ctx.db, null, { role: 'member' });
      const auth = bearer({ ...toPayload(guest), tenantId: tenant.id, role: 'guest' });

      const res = await request(ctx.server).get(ME_ROUTE).set('Authorization', auth);

      expect(res.status).toBe(401);
      expect(errorBody(res).message).toBe('Back-office authentication required');
    });
  });

  it('3. no Authorization header is 401', async () => {
    const res = await request(ctx.server).get(ME_ROUTE);

    expect(res.status).toBe(401);
    expect(errorBody(res).message).toBe('Back-office authentication required');
  });

  it('4. deactivating the staff row mid-session gets 403 on the next call, even though the token is still valid', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    expect((await request(ctx.server).get(ME_ROUTE).set('Authorization', auth)).status).toBe(200);

    await ctx.db.update(backofficeUsers).set({ isActive: false }).where(eq(backofficeUsers.id, staff.id));

    const res = await request(ctx.server).get(ME_ROUTE).set('Authorization', auth);
    expect(res.status).toBe(403);
    expect(errorBody(res).message).toBe('Back-office access required');
  });

  it('5. a soft-deleted staff row is 403', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    await ctx.db.update(backofficeUsers).set({ deletedAt: new Date() }).where(eq(backofficeUsers.id, staff.id));

    const res = await request(ctx.server).get(ME_ROUTE).set('Authorization', auth);
    expect(res.status).toBe(403);
    expect(errorBody(res).message).toBe('Back-office access required');
  });

  it('6. succeeds with no active workspace anywhere in the database — the route does not force a tenant', async () => {
    const staff = await createBackofficeUser({ role: 'read_only' });

    // truncateAll ran in beforeEach and nothing here inserted a tenant: prove it.
    expect(await ctx.db.select().from(tenants)).toHaveLength(0);

    const res = await request(ctx.server).get(ME_ROUTE).set('Authorization', backofficeBearer(staff.id));
    expect(res.status).toBe(200);
  });

  it('7. writes exactly one backoffice_audit_logs row per successful call, tenant_id null, actor set', async () => {
    const staff = await createBackofficeUser({ role: 'engineer' });
    const auth = backofficeBearer(staff.id);

    expect((await request(ctx.server).get(ME_ROUTE).set('Authorization', auth)).status).toBe(200);

    const afterFirst = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(eq(backofficeAuditLogs.actorBackofficeUserId, staff.id));
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0].tenantId).toBeNull();
    expect(afterFirst[0].actorBackofficeUserId).toBe(staff.id);
    expect(afterFirst[0].action).toBe('billing.me.read');

    expect((await request(ctx.server).get(ME_ROUTE).set('Authorization', auth)).status).toBe(200);

    const afterSecond = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(eq(backofficeAuditLogs.actorBackofficeUserId, staff.id));
    expect(afterSecond).toHaveLength(2);
  });

  it('8. a back-office token is rejected on a normal tenant-scoped customer route', async () => {
    const staff = await createBackofficeUser({ role: 'support' });

    const res = await request(ctx.server).get('/projects').set('Authorization', backofficeBearer(staff.id));

    expect(res.status).toBe(401);
  });
});
