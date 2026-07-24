import './setup/env';

import { and, eq } from 'drizzle-orm';

import { GuestAccessService } from '../../src/modules/guest/guest-access.service';
import { guestProjectAccess } from '../../src/schema';
import { createProject, createTenant, createUser } from './setup/factories';
import { createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-013 — GuestAccessService owns guest_project_access: grant / revoke /
 * listProjectIds / canAccessProject, tenant-scoped and soft-delete aware.
 */
describe('STORY-013 GuestAccessService', () => {
  let ctx: TestContext;
  let service: GuestAccessService;

  beforeAll(async () => {
    ctx = await createTestApp();
    service = ctx.app.get(GuestAccessService);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  async function fixture() {
    const tenant = await createTenant(ctx.db);
    const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });
    const guest = await createUser(ctx.db, null, { role: 'member' });
    const projectA = await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
    const projectB = await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
    return { tenant, owner, guest, projectA, projectB };
  }

  it('grants access, then listProjectIds and canAccessProject reflect it', async () => {
    const { tenant, owner, guest, projectA, projectB } = await fixture();

    await service.grant(tenant.id, guest.id, projectA.id, owner.id);

    expect(await service.listProjectIds(guest.id, tenant.id)).toEqual([projectA.id]);
    expect(await service.canAccessProject(guest.id, tenant.id, projectA.id)).toBe(true);
    // A project they were never granted is not accessible.
    expect(await service.canAccessProject(guest.id, tenant.id, projectB.id)).toBe(false);
  });

  it('revoke (soft delete) removes it from the list but leaves the row for history', async () => {
    const { tenant, owner, guest, projectA } = await fixture();
    await service.grant(tenant.id, guest.id, projectA.id, owner.id);

    await service.revoke(tenant.id, guest.id, projectA.id);

    expect(await service.listProjectIds(guest.id, tenant.id)).toEqual([]);
    expect(await service.canAccessProject(guest.id, tenant.id, projectA.id)).toBe(false);

    const rows = await ctx.db
      .select()
      .from(guestProjectAccess)
      .where(and(eq(guestProjectAccess.userId, guest.id), eq(guestProjectAccess.projectId, projectA.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0].deletedAt).not.toBeNull();
  });

  it('re-granting a revoked project reactivates the same row (no duplicate)', async () => {
    const { tenant, owner, guest, projectA } = await fixture();
    await service.grant(tenant.id, guest.id, projectA.id, owner.id);
    await service.revoke(tenant.id, guest.id, projectA.id);

    await service.grant(tenant.id, guest.id, projectA.id, owner.id);

    expect(await service.listProjectIds(guest.id, tenant.id)).toEqual([projectA.id]);
    const rows = await ctx.db
      .select()
      .from(guestProjectAccess)
      .where(and(eq(guestProjectAccess.userId, guest.id), eq(guestProjectAccess.projectId, projectA.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0].deletedAt).toBeNull();
  });

  it('scopes reads to the tenant — access in one workspace is invisible from another', async () => {
    const { tenant, owner, guest, projectA } = await fixture();
    const otherTenant = await createTenant(ctx.db);
    await service.grant(tenant.id, guest.id, projectA.id, owner.id);

    expect(await service.listProjectIds(guest.id, otherTenant.id)).toEqual([]);
    expect(await service.canAccessProject(guest.id, otherTenant.id, projectA.id)).toBe(false);
  });

  it('filterAccessibleProjectIds returns only the granted subset', async () => {
    const { tenant, owner, guest, projectA, projectB } = await fixture();
    await service.grant(tenant.id, guest.id, projectA.id, owner.id);

    expect(await service.filterAccessibleProjectIds(guest.id, tenant.id, [projectA.id, projectB.id])).toEqual([
      projectA.id,
    ]);
    expect(await service.filterAccessibleProjectIds(guest.id, tenant.id, [])).toEqual([]);
  });
});
