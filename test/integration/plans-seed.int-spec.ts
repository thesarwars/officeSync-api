import './setup/env';

import { eq } from 'drizzle-orm';

import { seedPlans, PLAN_SEEDS } from '../../scripts/seed-plans';
import { plans, subscriptions } from '../../src/schema';
import { createTenant } from './setup/factories';
import { createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-018 — the plans limits/pricing extension + idempotent seed.
 */
describe('STORY-018 plans seed', () => {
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

  it('seeds the four tiers with their limits', async () => {
    const count = await seedPlans(ctx.db);
    expect(count).toBe(4);

    const rows = await ctx.db.select().from(plans);
    expect(rows.map((r) => r.code).sort()).toEqual(['business', 'enterprise', 'free', 'pro']);

    const free = rows.find((r) => r.code === 'free')!;
    expect(free.limits).toMatchObject({
      maxUsers: 3,
      maxProjects: 1,
      maxTasks: 50,
      maxGuestsTotal: 0,
      maxGuestsPerProject: 0,
      historyDays: 90,
      guestsEnabled: false,
      advancedSearch: false,
    });
    // Legacy max_users stays in sync with limits.maxUsers.
    expect(free.maxUsers).toBe(3);

    const pro = rows.find((r) => r.code === 'pro')!;
    expect(pro.limits).toMatchObject({
      maxProjects: 10,
      historyDays: null,
      guestsEnabled: true,
      maxGuestsTotal: 10, // workspace-wide guest cap (PRD: Pro = 10 total)
    });
    expect(pro.priceAmount).toBe(1000);
    expect(pro.priceAmountYearly).toBe(10200); // 15% off 12× monthly

    // Business/Enterprise carry unlimited (null) numeric limits; Business gains a
    // 15%-off yearly price (STORY-023 / catalog update).
    const business = rows.find((r) => r.code === 'business')!;
    expect(business.limits).toMatchObject({
      maxUsers: null,
      maxProjects: null,
      maxTasks: null,
      maxGuestsTotal: null,
    });
    expect(business.priceAmountYearly).toBe(25500); // 15% off 12× monthly
  });

  it('is idempotent — a second run upserts, never duplicates', async () => {
    await seedPlans(ctx.db);
    await seedPlans(ctx.db);

    const rows = await ctx.db.select().from(plans);
    expect(rows).toHaveLength(PLAN_SEEDS.length);
    // One row per code (unique).
    expect(new Set(rows.map((r) => r.code)).size).toBe(rows.length);
  });

  it('subscriptions.limits_override accepts a partial PlanLimits object', async () => {
    await seedPlans(ctx.db);
    const tenant = await createTenant(ctx.db);
    const [free] = await ctx.db.select().from(plans).where(eq(plans.code, 'free'));

    const [sub] = await ctx.db
      .insert(subscriptions)
      .values({
        tenantId: tenant.id,
        planId: free.id,
        status: 'active',
        limitsOverride: { maxProjects: 99, ganttEnabled: true },
      })
      .returning();

    expect(sub.limitsOverride).toEqual({ maxProjects: 99, ganttEnabled: true });
  });
});
