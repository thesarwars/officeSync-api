import './setup/env';

import { and, eq } from 'drizzle-orm';

import { EntitlementsService } from '../../src/modules/billing/entitlements.service';
import { BillingService } from '../../src/modules/billing/billing.service';
import { FREE_LIMITS } from '../../src/modules/billing/plan-limits.constants';
import { files, plans, projects, subscriptions, tasks, workspaceMembers } from '../../src/schema';
import { createProject, createTenant, createUser, subscribeTenant } from './setup/factories';
import { createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-019 — EntitlementsService resolution + limit enforcement. Resolution is
 * subscription.limits_override ?? plan.limits ?? Free; a workspace with no
 * subscription (or a plan with null limits) is Free.
 */
describe('STORY-019 entitlements', () => {
  let ctx: TestContext;
  let entitlements: EntitlementsService;

  beforeAll(async () => {
    ctx = await createTestApp();
    entitlements = ctx.app.get(EntitlementsService);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  describe('getLimits resolution', () => {
    it('treats a workspace with no subscription as Free', async () => {
      const tenant = await createTenant(ctx.db);
      expect(await entitlements.getLimits(tenant.id)).toMatchObject({ maxProjects: 1, guestsEnabled: false });
    });

    it('treats a plan with null limits as Free', async () => {
      const tenant = await createTenant(ctx.db);
      // A tier drafted in the back office before its limits were filled in. It must
      // not become an implicit unlimited plan.
      const [unconfigured] = await ctx.db
        .insert(plans)
        .values({ name: 'Draft', code: `draft-${tenant.id.slice(0, 8)}`, priceAmount: 0, interval: 'month' })
        .returning();
      await ctx.db.insert(subscriptions).values({ tenantId: tenant.id, planId: unconfigured.id, status: 'active' });

      expect(await entitlements.getLimits(tenant.id)).toEqual(FREE_LIMITS);
    });

    it('uses the plan limits when subscribed', async () => {
      const tenant = await createTenant(ctx.db);
      await subscribeTenant(ctx.db, tenant.id, 'pro');
      expect(await entitlements.getLimits(tenant.id)).toMatchObject({ maxProjects: 10, guestsEnabled: true });
    });

    it('a newly-onboarded workspace lands on Free, active, with no trial window', async () => {
      const tenant = await createTenant(ctx.db);
      // Mirrors onboarding.startTrial. The trial plan is gone: what a new workspace
      // gets is the real, public Free plan — not a hidden tier with Pro limits.
      const subscription = await ctx.app.get(BillingService).createDefaultSubscription(tenant.id);

      expect(subscription.status).toBe('active');
      expect(subscription.trialEnd).toBeNull();

      const [plan] = await ctx.db.select().from(plans).where(eq(plans.id, subscription.planId));
      expect(plan.code).toBe('free');

      expect(await entitlements.getLimits(tenant.id)).toEqual(FREE_LIMITS);
    });

    it('never downgrades an existing paid subscription', async () => {
      const tenant = await createTenant(ctx.db);
      await subscribeTenant(ctx.db, tenant.id, 'pro');

      // `subscriptions.tenant_id` is unique, so a second provisioning call conflicts.
      // It must return the row as it stands rather than resetting the workspace to Free.
      await ctx.app.get(BillingService).createDefaultSubscription(tenant.id);

      expect(await entitlements.getLimits(tenant.id)).toMatchObject({ maxProjects: 10, guestsEnabled: true });
    });

    it('merges limits_override field-by-field over the plan', async () => {
      const tenant = await createTenant(ctx.db);
      await subscribeTenant(ctx.db, tenant.id, 'free');
      await ctx.db
        .update(subscriptions)
        .set({ limitsOverride: { maxProjects: 99 } })
        .where(eq(subscriptions.tenantId, tenant.id));

      const limits = await entitlements.getLimits(tenant.id);
      expect(limits.maxProjects).toBe(99); // overridden
      expect(limits.maxTasks).toBe(50); // still Free's
    });
  });

  describe('assertCanCreate', () => {
    async function tenantWith(count: { projects?: number; tasks?: number; users?: number }) {
      const tenant = await createTenant(ctx.db);
      const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });
      for (let i = 0; i < (count.projects ?? 0); i++) {
        await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
      }
      for (let i = 0; i < (count.users ?? 0); i++) {
        const u = await createUser(ctx.db, tenant.id, { role: 'member' });
        await ctx.db
          .insert(workspaceMembers)
          .values({ tenantId: tenant.id, userId: u.id, role: 'member', status: 'active', joinedAt: new Date() });
      }
      return tenant;
    }

    it('blocks the 2nd project on Free (limit 1) with LIMIT_PROJECTS', async () => {
      const tenant = await tenantWith({ projects: 1 });
      await expect(entitlements.assertCanCreate(tenant.id, 'project')).rejects.toMatchObject({
        response: { code: 'LIMIT_PROJECTS' },
      });
    });

    it('allows the 2nd project on Pro (limit 10)', async () => {
      const tenant = await tenantWith({ projects: 1 });
      await subscribeTenant(ctx.db, tenant.id, 'pro');
      await expect(entitlements.assertCanCreate(tenant.id, 'project')).resolves.toBeUndefined();
    });

    it('blocks the 11th non-guest member on Pro (limit 10)', async () => {
      const tenant = await tenantWith({ users: 10 });
      await subscribeTenant(ctx.db, tenant.id, 'pro');
      await expect(entitlements.assertCanCreate(tenant.id, 'user')).rejects.toMatchObject({
        response: { code: 'LIMIT_USERS' },
      });
    });

    it('does not count guests against the member seat limit', async () => {
      const tenant = await tenantWith({ users: 3 }); // Free maxUsers = 3
      // Add a guest — must not push the count over the seat cap.
      const guest = await createUser(ctx.db, null, { role: 'member' });
      await ctx.db
        .insert(workspaceMembers)
        .values({ tenantId: tenant.id, userId: guest.id, role: 'guest', status: 'active', joinedAt: new Date() });

      // Still exactly at the limit (3 members), so blocked — but the guest didn't inflate it.
      await expect(entitlements.assertCanCreate(tenant.id, 'user')).rejects.toMatchObject({
        response: { code: 'LIMIT_USERS' },
      });
      await subscribeTenant(ctx.db, tenant.id, 'pro'); // limit 10 now
      await expect(entitlements.assertCanCreate(tenant.id, 'user')).resolves.toBeUndefined();
    });

    it('never blocks when the limit is null (Business/unlimited)', async () => {
      const tenant = await tenantWith({ projects: 50 });
      await subscribeTenant(ctx.db, tenant.id, 'business');
      await expect(entitlements.assertCanCreate(tenant.id, 'project')).resolves.toBeUndefined();
    });
  });

  describe('features + storage + guests', () => {
    it('gates features by plan flags', async () => {
      const tenant = await createTenant(ctx.db);
      expect(await entitlements.isFeatureEnabled(tenant.id, 'advancedSearch')).toBe(false); // Free
      await expect(entitlements.assertFeature(tenant.id, 'advancedSearch')).rejects.toMatchObject({
        response: { code: 'FEATURE_DISABLED' },
      });

      await subscribeTenant(ctx.db, tenant.id, 'pro');
      expect(await entitlements.isFeatureEnabled(tenant.id, 'advancedSearch')).toBe(true);
      await expect(entitlements.assertFeature(tenant.id, 'advancedSearch')).resolves.toBeUndefined();
    });

    it('blocks guest invites on Free (guests disabled), allows on Pro', async () => {
      const tenant = await createTenant(ctx.db);
      const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });
      const project = await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });

      await expect(entitlements.assertCanInviteGuest(tenant.id, project.id)).rejects.toMatchObject({
        response: { code: 'LIMIT_GUESTS' },
      });

      await subscribeTenant(ctx.db, tenant.id, 'pro');
      await expect(entitlements.assertCanInviteGuest(tenant.id, project.id)).resolves.toBeUndefined();
    });

    it('blocks a new guest once the workspace-wide total cap is reached', async () => {
      const tenant = await createTenant(ctx.db);
      const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });
      const projectB = await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
      await subscribeTenant(ctx.db, tenant.id, 'pro'); // guests enabled, per-project 1
      // Tighten just the total cap to 1 via override so the test stays small.
      await ctx.db
        .update(subscriptions)
        .set({ limitsOverride: { maxGuestsTotal: 1 } })
        .where(eq(subscriptions.tenantId, tenant.id));

      // One active guest → the workspace is at its total cap.
      const guest = await createUser(ctx.db, null, { role: 'member' });
      await ctx.db
        .insert(workspaceMembers)
        .values({ tenantId: tenant.id, userId: guest.id, role: 'guest', status: 'active', joinedAt: new Date() });

      // A new guest on a DIFFERENT project (per-project count is 0, so that cap is
      // fine) is still blocked by the workspace-wide total.
      await expect(entitlements.assertCanInviteGuest(tenant.id, projectB.id)).rejects.toMatchObject({
        response: { code: 'LIMIT_GUESTS' },
      });
    });

    it('enforces the storage quota', async () => {
      const tenant = await createTenant(ctx.db);
      const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });
      // Free storage = 1 GB. Seed a file that uses ~1 GB.
      await ctx.db.insert(files).values({
        tenantId: tenant.id,
        uploaderId: owner.id,
        originalName: 'big.bin',
        url: 'x',
        key: 'k',
        bucket: 'b',
        sizeBytes: FREE_LIMITS.storageBytes! - 100,
        mimeType: 'application/octet-stream',
        source: 'other',
      });

      await expect(entitlements.assertStorageAvailable(tenant.id, 1000)).rejects.toMatchObject({
        response: { code: 'LIMIT_STORAGE' },
      });
      await expect(entitlements.assertStorageAvailable(tenant.id, 50)).resolves.toBeUndefined();
    });
  });

  describe('getHistoryCutoff', () => {
    it('returns a 90-day cutoff on Free and null on Pro', async () => {
      const tenant = await createTenant(ctx.db);
      const cutoff = await entitlements.getHistoryCutoff(tenant.id);
      expect(cutoff).toBeInstanceOf(Date);
      const days = (Date.now() - (cutoff as Date).getTime()) / 86_400_000;
      expect(Math.round(days)).toBe(90);

      await subscribeTenant(ctx.db, tenant.id, 'pro');
      expect(await entitlements.getHistoryCutoff(tenant.id)).toBeNull();
    });
  });
});
