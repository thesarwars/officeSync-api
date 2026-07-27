import './setup/env';

import { eq } from 'drizzle-orm';

import { backfillWorkspaceMembers } from '../../scripts/backfill-workspace-members';
import { users, workspaceMembers } from '../../src/schema';
import { createTenant, createUser } from './setup/factories';
import { createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-007 — the backfill must give every existing (onboarded) user exactly one
 * active workspace membership and point their last_active_workspace_id at their
 * current tenant, without changing anything for single-workspace users. It must
 * be safe to re-run.
 */
describe('STORY-007 workspace_members backfill', () => {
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

  it('creates exactly one active membership per tenant-user, carrying role and joined_at', async () => {
    const tenantA = await createTenant(ctx.db);
    const tenantB = await createTenant(ctx.db);
    const owner = await createUser(ctx.db, tenantA.id, { role: 'owner' });
    const member = await createUser(ctx.db, tenantA.id, { role: 'member' });
    const adminB = await createUser(ctx.db, tenantB.id, { role: 'admin' });

    const result = await backfillWorkspaceMembers(ctx.db);
    expect(result.membershipsInserted).toBe(3);

    const rows = await ctx.db.select().from(workspaceMembers);
    expect(rows).toHaveLength(3);

    const ownerRow = rows.find((r) => r.userId === owner.id)!;
    expect(ownerRow.tenantId).toBe(tenantA.id);
    expect(ownerRow.role).toBe('owner');
    expect(ownerRow.status).toBe('active');
    // joined_at is copied from the user's created_at, so returning users keep their original join date.
    expect(ownerRow.joinedAt).toEqual(owner.createdAt);

    expect(rows.find((r) => r.userId === member.id)!.role).toBe('member');
    expect(rows.find((r) => r.userId === adminB.id)!.tenantId).toBe(tenantB.id);
  });

  it('points last_active_workspace_id at the user tenant', async () => {
    const tenant = await createTenant(ctx.db);
    const user = await createUser(ctx.db, tenant.id);

    const result = await backfillWorkspaceMembers(ctx.db);
    expect(result.usersUpdated).toBe(1);

    const [row] = await ctx.db.select().from(users).where(eq(users.id, user.id));
    expect(row.lastActiveWorkspaceId).toBe(tenant.id);
  });

  it('skips users with no tenant (onboarding incomplete)', async () => {
    const orphan = await createUser(ctx.db, null);

    const result = await backfillWorkspaceMembers(ctx.db);
    expect(result.membershipsInserted).toBe(0);

    const memberships = await ctx.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, orphan.id));
    expect(memberships).toHaveLength(0);

    const [row] = await ctx.db.select().from(users).where(eq(users.id, orphan.id));
    expect(row.lastActiveWorkspaceId).toBeNull();
  });

  it('is idempotent: a second run inserts/updates nothing and preserves later edits', async () => {
    const tenant = await createTenant(ctx.db);
    const user = await createUser(ctx.db, tenant.id, { role: 'member' });

    const first = await backfillWorkspaceMembers(ctx.db);
    expect(first).toEqual({ membershipsInserted: 1, usersUpdated: 1 });

    // A role change made after the first backfill must survive a re-run (ON CONFLICT DO NOTHING).
    await ctx.db.update(workspaceMembers).set({ role: 'admin' }).where(eq(workspaceMembers.userId, user.id));

    const second = await backfillWorkspaceMembers(ctx.db);
    expect(second).toEqual({ membershipsInserted: 0, usersUpdated: 0 });

    const rows = await ctx.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].role).toBe('admin');
  });
});
