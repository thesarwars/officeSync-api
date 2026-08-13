import './setup/env';

import { eq, sql } from 'drizzle-orm';
import request from 'supertest';

import { EntitlementsService } from '../../src/modules/billing/entitlements.service';
import { FREE_LIMITS } from '../../src/modules/billing/plan-limits.constants';
import { plans, subscriptions, tenants, workspaceMembers } from '../../src/schema';
import { createTenant, createUser, toPayload } from './setup/factories';
import { bearer, body, createTestApp, truncateAll, type TestContext } from './setup/test-app';

interface FinishOnboardingBody {
  success: boolean;
  planCode: string;
  subscriptionId: string;
}

/**
 * A new signup lands on **Free**, not on a trial.
 *
 * The product used to finish onboarding by lazily creating a hidden `trial` plan carrying
 * Pro-equivalent limits, subscribing the workspace to it with `status = 'trial'`, and putting
 * the tenant on `status = 'trial'` with a 30-day countdown. All of that is gone. These tests
 * drive the real HTTP route rather than the service, because the route is what a signup
 * actually hits, and assert against the database rather than the response alone.
 */
describe('new signups are provisioned on Free', () => {
  let ctx: TestContext;

  const ROUTE = '/onboarding/start-trial';

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  /** A workspace mid-onboarding: tenant not yet onboarded, caller an active owner of it. */
  async function pendingWorkspace() {
    const tenant = await createTenant(ctx.db, { status: 'onboarding', onboarded: false });
    const user = await createUser(ctx.db, tenant.id, { role: 'owner' });
    await ctx.db.insert(workspaceMembers).values({
      tenantId: tenant.id,
      userId: user.id,
      role: 'owner',
      status: 'active',
      joinedAt: new Date(),
    });
    return { tenant, user, auth: bearer(toPayload(user)) };
  }

  it('subscribes the workspace to the free plan, active, with no trial window', async () => {
    const { tenant, auth } = await pendingWorkspace();

    const res = await request(ctx.app.getHttpServer()).post(ROUTE).set('Authorization', auth).expect(200);

    // The route reports which plan it actually provisioned rather than asserting 'free'
    // blindly — see OnboardingService.startTrial.
    expect(body<FinishOnboardingBody>(res).data).toMatchObject({ success: true, planCode: 'free' });

    const [subscription] = await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenant.id));
    expect(subscription.status).toBe('active');
    expect(subscription.trialEnd).toBeNull();
    // Free never renews, so there is no period end to advertise either.
    expect(subscription.currentPeriodEnd).toBeNull();

    const [plan] = await ctx.db.select().from(plans).where(eq(plans.id, subscription.planId));
    expect(plan.code).toBe('free');
    // The plan a signup lands on has to be the real, public one — not a hidden tier.
    expect(plan.active).toBe(true);
    expect(plan.deletedAt).toBeNull();
  });

  it('leaves the tenant active rather than on a trial countdown', async () => {
    const { tenant, auth } = await pendingWorkspace();

    await request(ctx.app.getHttpServer()).post(ROUTE).set('Authorization', auth).expect(200);

    const [row] = await ctx.db.select().from(tenants).where(eq(tenants.id, tenant.id));
    expect(row.onboarded).toBe(true);
    expect(row.status).toBe('active');
    // Both columns are still on the table for historical rows; nothing writes them now.
    expect(row.trialStartedAt).toBeNull();
    expect(row.trialEndsAt).toBeNull();
  });

  it('enforces Free entitlements immediately, not Pro-equivalent trial limits', async () => {
    const { tenant, auth } = await pendingWorkspace();

    await request(ctx.app.getHttpServer()).post(ROUTE).set('Authorization', auth).expect(200);

    // The old trial granted 10 projects and guest access. A new workspace gets neither.
    const limits = await ctx.app.get(EntitlementsService).getLimits(tenant.id);
    expect(limits).toEqual(FREE_LIMITS);
    expect(limits.maxProjects).toBe(1);
    expect(limits.guestsEnabled).toBe(false);
  });

  it('never creates a trial plan row, even on a database that has none', async () => {
    const { auth } = await pendingWorkspace();

    // `truncateAll` empties `plans`, so this is the case the old code lazily created the
    // trial plan for: nothing to resolve, so it invented one. Free is recreated instead.
    expect(await ctx.db.select().from(plans)).toHaveLength(0);

    await request(ctx.app.getHttpServer()).post(ROUTE).set('Authorization', auth).expect(200);

    const codes = (await ctx.db.select({ code: plans.code }).from(plans)).map((p) => p.code);
    expect(codes).toEqual(['free']);
  });

  it('defaults a subscription with no explicit status to active at the column level', async () => {
    // Migration 0031. The schema default used to be 'trial', so any insert that named no
    // status produced one — a second, silent way back into the state 0030 cleared.
    const tenant = await createTenant(ctx.db);
    const [plan] = await ctx.db
      .insert(plans)
      .values({ name: 'Free', code: 'free', priceAmount: 0, interval: 'month', limits: FREE_LIMITS })
      .returning();

    await ctx.db.execute(sql`insert into subscriptions (tenant_id, plan_id) values (${tenant.id}, ${plan.id})`);

    const [row] = await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenant.id));
    expect(row.status).toBe('active');
  });
});
