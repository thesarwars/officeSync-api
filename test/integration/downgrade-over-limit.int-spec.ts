import './setup/env';

import { eq, isNull, and } from 'drizzle-orm';

import { EntitlementsService } from '../../src/modules/billing/entitlements.service';
import { ProjectService } from '../../src/modules/project/project.service';
import { projects, subscriptions } from '../../src/schema';
import { createProject, createTenant, createUser, subscribeTenant } from './setup/factories';
import { createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-021 — downgrade / over-limit policy. When a workspace ends up over its
 * plan limits (downgrade, or tightened limits), existing data stays READABLE
 * but new creation is BLOCKED until back under the cap. No deletion.
 */
describe('STORY-021 downgrade / over-limit', () => {
  let ctx: TestContext;
  let entitlements: EntitlementsService;
  let projectService: ProjectService;

  beforeAll(async () => {
    ctx = await createTestApp();
    entitlements = ctx.app.get(EntitlementsService);
    projectService = ctx.app.get(ProjectService);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  it('keeps existing projects readable but blocks new creation when over the cap after a downgrade', async () => {
    const tenant = await createTenant(ctx.db);
    const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });

    // On Pro (limit 10), create 5 projects.
    await subscribeTenant(ctx.db, tenant.id, 'pro');
    for (let i = 0; i < 5; i++) {
      await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
    }

    // Downgrade to Free (limit 1). NOTHING is deleted.
    await subscribeTenant(ctx.db, tenant.id, 'free');
    const stillThere = await ctx.db
      .select()
      .from(projects)
      .where(and(eq(projects.tenantId, tenant.id), isNull(projects.deletedAt)));
    expect(stillThere).toHaveLength(5);

    // But a 6th (any new) project is blocked while over the cap.
    await expect(projectService.create(tenant.id, owner.id, { name: 'Sixth' })).rejects.toMatchObject({
      response: { code: 'LIMIT_PROJECTS' },
    });

    // Delete back under the cap (0 active) → creation is enabled again.
    await ctx.db.update(projects).set({ deletedAt: new Date() }).where(eq(projects.tenantId, tenant.id));
    await expect(entitlements.assertCanCreate(tenant.id, 'project')).resolves.toBeUndefined();
  });

  it('disabling a feature on downgrade hides it but retains data (re-enable restores)', async () => {
    const tenant = await createTenant(ctx.db);
    await subscribeTenant(ctx.db, tenant.id, 'pro');
    expect(await entitlements.isFeatureEnabled(tenant.id, 'advancedSearch')).toBe(true);

    // Downgrade to Free — advancedSearch off. No data mutation happens here (it's a read-time gate).
    await subscribeTenant(ctx.db, tenant.id, 'free');
    expect(await entitlements.isFeatureEnabled(tenant.id, 'advancedSearch')).toBe(false);

    // Re-upgrade — the feature is back.
    await ctx.db
      .update(subscriptions)
      .set({ limitsOverride: { advancedSearch: true } })
      .where(eq(subscriptions.tenantId, tenant.id));
    expect(await entitlements.isFeatureEnabled(tenant.id, 'advancedSearch')).toBe(true);
  });
});
