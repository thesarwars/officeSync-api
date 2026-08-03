import './setup/env';

import request from 'supertest';

import { workspaceMembers, type WorkspaceMember } from '../../src/schema';
import { createInvoice, createTenant, createUser } from './setup/factories';
import {
  accessTokenFor,
  body,
  createTestApp,
  truncateAll,
  type TestContext,
  type TestUserPayload,
} from './setup/test-app';

/**
 * STORY-025 — GET /billing/invoices: tenant-scoped invoice history, most
 * recent first, owner/admin only.
 */
describe('STORY-025 GET /billing/invoices', () => {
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

  function bearer(
    user: { id: string; email: string; displayName: string; msUserId: string | null },
    tenantId: string,
    role: WorkspaceMember['role'],
  ) {
    const payload: TestUserPayload = {
      id: user.id,
      tenantId,
      email: user.email,
      displayName: user.displayName,
      role,
      msUserId: user.msUserId,
    };
    return `Bearer ${accessTokenFor(payload)}`;
  }

  // `role` here is the *workspace_members* role RolesGuard/GuestScopeGuard actually
  // resolve. `users.role` is the separate legacy enum (no 'guest' value), so it's
  // always seeded as 'member' regardless.
  async function workspace(role: WorkspaceMember['role'] = 'owner') {
    const tenant = await createTenant(ctx.db);
    const user = await createUser(ctx.db, tenant.id, { role: 'member' });
    await ctx.db
      .insert(workspaceMembers)
      .values({ tenantId: tenant.id, userId: user.id, role, status: 'active', joinedAt: new Date() });
    return { tenant, user, authz: bearer(user, tenant.id, role) };
  }

  it("only returns the caller's tenant invoices, newest first", async () => {
    const { tenant: tenantA, authz } = await workspace('owner');
    const { tenant: tenantB } = await workspace('owner');

    const older = await createInvoice(ctx.db, tenantA.id, { createdAt: new Date('2025-01-01T00:00:00Z') });
    const newer = await createInvoice(ctx.db, tenantA.id, { createdAt: new Date('2025-06-01T00:00:00Z') });
    await createInvoice(ctx.db, tenantB.id); // must not leak into tenant A's list

    const res = await request(ctx.server).get('/billing/invoices').set('Authorization', authz);

    expect(res.status).toBe(200);
    const rows = body<{ id: string }[]>(res).data;
    expect(rows.map((r) => r.id)).toEqual([newer.id, older.id]);
  });

  it('excludes soft-deleted invoices', async () => {
    const { tenant, authz } = await workspace('owner');
    const visible = await createInvoice(ctx.db, tenant.id);
    await createInvoice(ctx.db, tenant.id, { deletedAt: new Date() });

    const res = await request(ctx.server).get('/billing/invoices').set('Authorization', authz);

    const rows = body<{ id: string }[]>(res).data;
    expect(rows.map((r) => r.id)).toEqual([visible.id]);
  });

  it('an admin can read invoices', async () => {
    const { tenant, authz } = await workspace('admin');
    await createInvoice(ctx.db, tenant.id);

    const res = await request(ctx.server).get('/billing/invoices').set('Authorization', authz);
    expect(res.status).toBe(200);
    expect(body<unknown[]>(res).data).toHaveLength(1);
  });

  it('a plain member is forbidden', async () => {
    const { tenant, authz } = await workspace('member');
    await createInvoice(ctx.db, tenant.id);

    const res = await request(ctx.server).get('/billing/invoices').set('Authorization', authz);
    expect(res.status).toBe(403);
  });

  it('a guest is forbidden (not a marked GuestReadable route)', async () => {
    const { tenant, authz } = await workspace('guest');
    await createInvoice(ctx.db, tenant.id);

    const res = await request(ctx.server).get('/billing/invoices').set('Authorization', authz);
    expect(res.status).toBe(403);
  });
});
