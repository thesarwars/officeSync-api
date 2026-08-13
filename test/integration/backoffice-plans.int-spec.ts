import './setup/env';

import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { sign } from 'jsonwebtoken';
import request from 'supertest';

import { backofficeAuditLogs, backofficeUsers, plans, subscriptions } from '../../src/schema';
import type { BackOfficePlanDto } from '../../src/modules/back-office/plans/dto/plan.dto';
import type { BackofficeRole } from '../../src/modules/back-office/schema/backoffice-user.schema';
import type { PlanLimits } from '../../src/modules/billing/schema/billing.schema';
import { seedPlans } from '../../scripts/seed-plans';
import { createTenant } from './setup/factories';
import { body, createTestApp, errorBody, truncateAll, type TestContext } from './setup/test-app';

type Insert<T extends { $inferInsert: unknown }> = T['$inferInsert'];

/** `Date` columns arrive as ISO strings over HTTP. */
type Serialized<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Serialized<U>[]
    : T extends object
      ? { [K in keyof T]: Serialized<T[K]> }
      : T;

type PlanBody = Serialized<BackOfficePlanDto>;

const LIMITS: PlanLimits = {
  maxUsers: 25,
  maxProjects: 40,
  maxTasks: null,
  maxGuestsTotal: 5,
  maxGuestsPerProject: 2,
  storageBytes: 10_737_418_240,
  historyDays: null,
  ganttEnabled: true,
  advancedSearch: true,
  followUpReminders: true,
  emailSignature: false,
  guestsEnabled: true,
};

/**
 * Back-office plan management — the first write surface in the back office.
 *
 * Bootstrap and helper style follow `backoffice-billing-lists.int-spec.ts`: `createTestApp`
 * boots the real `AppModule`, and a `backofficeBearer` signer plus thin row factories close
 * over `ctx`.
 *
 * The scenarios below are chosen around the two ways this API can do real damage — the
 * product resolves plans by code, and editing `limits` re-entitles every workspace already
 * on the plan — plus the permission split that keeps read access from implying repricing.
 */
describe('back-office plan management', () => {
  let ctx: TestContext;

  const ROUTE = '/back-office/plans';
  const planRoute = (id: string) => `${ROUTE}/${id}`;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  async function createBackofficeUser(role: BackofficeRole = 'super_admin') {
    const [row] = await ctx.db
      .insert(backofficeUsers)
      .values({
        email: `staff-${randomUUID()}@officesync.test`,
        // Never a real hash — nothing here exercises login, only the token + row check.
        passwordHash: 'not-a-real-hash',
        fullName: 'Test Staff',
        role,
      })
      .returning();
    return row;
  }

  /** Signs a token the way BackofficeAuthGuard expects: HS256, BACKOFFICE_JWT_SECRET, typ: 'backoffice'. */
  function backofficeBearer(staffId: string): string {
    const secret = process.env.BACKOFFICE_JWT_SECRET;
    if (!secret) throw new Error('BACKOFFICE_JWT_SECRET is not set for the integration harness');
    return `Bearer ${sign({ sub: staffId, typ: 'backoffice' }, secret, { expiresIn: '1h' })}`;
  }

  async function createPlan(overrides: Partial<Insert<typeof plans>> = {}) {
    const [row] = await ctx.db
      .insert(plans)
      .values({
        code: `plan-${randomUUID().slice(0, 8)}`,
        name: 'Test Plan',
        priceAmount: 500,
        interval: 'month',
        ...overrides,
      })
      .returning();
    return row;
  }

  // ---- Reads ----

  it('lists inactive plans that the customer catalog hides, with subscriber counts', async () => {
    const staff = await createBackofficeUser('read_only');
    await seedPlans(ctx.db);
    const retiredSoon = await createPlan({ code: 'legacy-tier', name: 'Legacy', active: false });

    const tenant = await createTenant(ctx.db);
    await ctx.db.insert(subscriptions).values({ tenantId: tenant.id, planId: retiredSoon.id, status: 'active' });

    const res = await request(ctx.app.getHttpServer())
      .get(ROUTE)
      .set('Authorization', backofficeBearer(staff.id))
      .expect(200);

    const rows = body<PlanBody[]>(res).data;
    const legacy = rows.find((p) => p.code === 'legacy-tier')!;

    // `GET /billing/plans` filters `active = true`; the operator view must not, or a plan
    // could never be reactivated once switched off.
    expect(legacy.active).toBe(false);
    expect(legacy.subscriberCount).toBe(1);
    expect(legacy.protected).toBe(false);
    // No Stripe ids in the harness, so nothing is checkout-ready.
    expect(legacy.stripeLinked).toBe(false);
    expect(rows.find((p) => p.code === 'free')!.protected).toBe(true);
  });

  it('orders the catalog on the same ladder as the customer-facing route', async () => {
    const staff = await createBackofficeUser('read_only');
    await seedPlans(ctx.db);

    const res = await request(ctx.app.getHttpServer())
      .get(ROUTE)
      .set('Authorization', backofficeBearer(staff.id))
      .expect(200);

    expect(body<PlanBody[]>(res).data.map((p) => p.code)).toEqual(['free', 'pro', 'business', 'enterprise']);
  });

  // ---- Permission split ----

  it.each<BackofficeRole>(['read_only', 'support', 'engineer'])(
    'lets %s read the catalog but refuses every write',
    async (role) => {
      const staff = await createBackofficeUser(role);
      const plan = await createPlan();
      const auth = backofficeBearer(staff.id);

      await request(ctx.app.getHttpServer()).get(ROUTE).set('Authorization', auth).expect(200);

      await request(ctx.app.getHttpServer())
        .post(ROUTE)
        .set('Authorization', auth)
        .send({ name: 'Growth', code: 'growth', priceAmount: 1500 })
        .expect(403);
      await request(ctx.app.getHttpServer())
        .patch(planRoute(plan.id))
        .set('Authorization', auth)
        .send({ priceAmount: 1 })
        .expect(403);
      await request(ctx.app.getHttpServer()).delete(planRoute(plan.id)).set('Authorization', auth).expect(403);

      // The refusal has to be real, not just a status code.
      const [unchanged] = await ctx.db.select().from(plans).where(eq(plans.id, plan.id));
      expect(unchanged.priceAmount).toBe(500);
    },
  );

  it('rejects an unauthenticated caller before it reaches the catalog', async () => {
    await request(ctx.app.getHttpServer()).get(ROUTE).expect(401);
    await request(ctx.app.getHttpServer()).post(ROUTE).send({ name: 'X', code: 'x', priceAmount: 0 }).expect(401);
  });

  // ---- Create ----

  it('creates a plan, normalizing omitted caps to unlimited and mirroring maxUsers', async () => {
    const staff = await createBackofficeUser('finance');

    const res = await request(ctx.app.getHttpServer())
      .post(ROUTE)
      .set('Authorization', backofficeBearer(staff.id))
      .send({
        name: '  Growth  ',
        code: 'growth',
        priceAmount: 1500,
        priceAmountYearly: 15300,
        currency: 'USD',
        interval: 'month',
        limits: {
          maxUsers: 25,
          // maxProjects deliberately omitted: an absent cap must be stored as an explicit
          // null (unlimited), never left off the jsonb where it would read back undefined.
          maxTasks: null,
          maxGuestsTotal: 5,
          maxGuestsPerProject: 2,
          storageBytes: 10_737_418_240,
          historyDays: null,
          ganttEnabled: true,
          advancedSearch: true,
          followUpReminders: true,
          emailSignature: false,
          guestsEnabled: true,
        },
      })
      .expect(201);

    const created = body<PlanBody>(res).data;
    expect(created.name).toBe('Growth');
    expect(created.subscriberCount).toBe(0);
    expect(created.stripeLinked).toBe(false);
    expect(created.protected).toBe(false);

    const [row] = await ctx.db.select().from(plans).where(eq(plans.code, 'growth'));
    expect(row.limits).toEqual({ ...LIMITS, maxProjects: null });
    expect(Object.keys(row.limits!).sort()).toEqual(Object.keys(LIMITS).sort());
    // The legacy column is derived, never accepted from the client.
    expect(row.maxUsers).toBe(25);
  });

  it('refuses a code that collides with a retired plan, and says so', async () => {
    const staff = await createBackofficeUser('finance');
    await createPlan({ code: 'growth', deletedAt: new Date(), active: false });

    const res = await request(ctx.app.getHttpServer())
      .post(ROUTE)
      .set('Authorization', backofficeBearer(staff.id))
      .send({ name: 'Growth', code: 'growth', priceAmount: 1500 })
      .expect(409);

    // `plans.code` is UNIQUE with no partial predicate, so the retired row still holds the
    // code. The message has to point at that, or the operator invents `growth-2`.
    expect(errorBody(res).message).toMatch(/retired/i);
  });

  it('rejects a malformed code rather than storing one the product cannot resolve', async () => {
    const staff = await createBackofficeUser('finance');

    for (const code of ['Growth', 'growth plan', 'growth_plan', '-growth', 'growth--plan']) {
      await request(ctx.app.getHttpServer())
        .post(ROUTE)
        .set('Authorization', backofficeBearer(staff.id))
        .send({ name: 'Growth', code, priceAmount: 1500 })
        .expect(400);
    }
  });

  // ---- Update ----

  it('applies a partial edit and leaves untouched columns alone', async () => {
    const staff = await createBackofficeUser('finance');
    const plan = await createPlan({ code: 'growth', name: 'Growth', priceAmount: 1500, limits: LIMITS });

    const res = await request(ctx.app.getHttpServer())
      .patch(planRoute(plan.id))
      .set('Authorization', backofficeBearer(staff.id))
      .send({ priceAmount: 1800 })
      .expect(200);

    const updated = body<PlanBody>(res).data;
    expect(updated.priceAmount).toBe(1800);
    expect(updated.name).toBe('Growth');
    expect(updated.limits).toEqual(LIMITS);
  });

  it('re-entitles existing subscribers when limits change', async () => {
    const staff = await createBackofficeUser('finance');
    const plan = await createPlan({ code: 'growth', limits: LIMITS });
    const tenant = await createTenant(ctx.db);
    await ctx.db.insert(subscriptions).values({ tenantId: tenant.id, planId: plan.id, status: 'active' });

    await request(ctx.app.getHttpServer())
      .patch(planRoute(plan.id))
      .set('Authorization', backofficeBearer(staff.id))
      .send({ limits: { ...LIMITS, maxProjects: 3, guestsEnabled: false } })
      .expect(200);

    // EntitlementsService resolves from `plans.limits` per request, so the workspace is
    // affected immediately — no redeploy, no per-tenant write. This is the blast radius
    // the endpoint's subscriberCount exists to warn about.
    const [row] = await ctx.db.select().from(plans).where(eq(plans.id, plan.id));
    expect(row.limits).toMatchObject({ maxProjects: 3, guestsEnabled: false });
  });

  it('ignores a code in the body — plans are resolved by code and may not be renamed', async () => {
    const staff = await createBackofficeUser('finance');
    const plan = await createPlan({ code: 'growth' });

    await request(ctx.app.getHttpServer())
      .patch(planRoute(plan.id))
      .set('Authorization', backofficeBearer(staff.id))
      .send({ code: 'growth-renamed', name: 'Renamed' })
      .expect(200);

    const [row] = await ctx.db.select().from(plans).where(eq(plans.id, plan.id));
    expect(row.code).toBe('growth');
    expect(row.name).toBe('Renamed');
  });

  it('refuses to deactivate a plan code the product resolves by name', async () => {
    const staff = await createBackofficeUser('super_admin');
    await seedPlans(ctx.db);
    const [free] = await ctx.db.select().from(plans).where(eq(plans.code, 'free'));

    const res = await request(ctx.app.getHttpServer())
      .patch(planRoute(free.id))
      .set('Authorization', backofficeBearer(staff.id))
      .send({ active: false })
      .expect(409);

    expect(errorBody(res).message).toMatch(/cannot be deactivated/i);

    // Free is what onboarding subscribes every new workspace to; switching it off would
    // break signup, not just hide a card.
    const [row] = await ctx.db.select().from(plans).where(eq(plans.id, free.id));
    expect(row.active).toBe(true);
  });

  it('still allows editing a protected plan — only removal is refused', async () => {
    const staff = await createBackofficeUser('super_admin');
    await seedPlans(ctx.db);
    const [pro] = await ctx.db.select().from(plans).where(eq(plans.code, 'pro'));

    await request(ctx.app.getHttpServer())
      .patch(planRoute(pro.id))
      .set('Authorization', backofficeBearer(staff.id))
      .send({ priceAmount: 1200, name: 'Pro (2026)' })
      .expect(200);

    const [row] = await ctx.db.select().from(plans).where(eq(plans.id, pro.id));
    expect(row.priceAmount).toBe(1200);
    expect(row.name).toBe('Pro (2026)');
  });

  it('404s on a retired plan rather than silently editing it', async () => {
    const staff = await createBackofficeUser('finance');
    const plan = await createPlan({ deletedAt: new Date(), active: false });

    await request(ctx.app.getHttpServer())
      .patch(planRoute(plan.id))
      .set('Authorization', backofficeBearer(staff.id))
      .send({ priceAmount: 999 })
      .expect(404);
  });

  // ---- Retire ----

  it('retires an unused plan by soft-deleting and deactivating it', async () => {
    const staff = await createBackofficeUser('finance');
    const plan = await createPlan({ code: 'growth' });

    await request(ctx.app.getHttpServer())
      .delete(planRoute(plan.id))
      .set('Authorization', backofficeBearer(staff.id))
      .expect(200);

    const [row] = await ctx.db.select().from(plans).where(eq(plans.id, plan.id));
    // Soft, so historical subscriptions and invoices keep a resolvable plan name.
    expect(row.deletedAt).not.toBeNull();
    expect(row.active).toBe(false);
  });

  it('refuses to retire a plan that still has subscribers, naming the count', async () => {
    const staff = await createBackofficeUser('finance');
    const plan = await createPlan({ code: 'growth' });
    const tenantA = await createTenant(ctx.db);
    const tenantB = await createTenant(ctx.db);
    await ctx.db.insert(subscriptions).values([
      { tenantId: tenantA.id, planId: plan.id, status: 'active' },
      { tenantId: tenantB.id, planId: plan.id, status: 'active' },
    ]);

    const res = await request(ctx.app.getHttpServer())
      .delete(planRoute(plan.id))
      .set('Authorization', backofficeBearer(staff.id))
      .expect(409);

    expect(errorBody(res).message).toContain('2 subscription');

    const [row] = await ctx.db.select().from(plans).where(eq(plans.id, plan.id));
    expect(row.deletedAt).toBeNull();
  });

  it.each(['free', 'pro', 'business', 'enterprise'])('refuses to retire the %s plan', async (code) => {
    const staff = await createBackofficeUser('super_admin');
    await seedPlans(ctx.db);
    const [plan] = await ctx.db.select().from(plans).where(eq(plans.code, code));

    await request(ctx.app.getHttpServer())
      .delete(planRoute(plan.id))
      .set('Authorization', backofficeBearer(staff.id))
      .expect(409);

    const [row] = await ctx.db.select().from(plans).where(eq(plans.id, plan.id));
    expect(row.deletedAt).toBeNull();
  });

  // ---- Audit ----

  it('audits a plan edit with the before/after of only the fields that changed', async () => {
    const staff = await createBackofficeUser('finance');
    const plan = await createPlan({ code: 'growth', name: 'Growth', priceAmount: 1500 });

    await request(ctx.app.getHttpServer())
      .patch(planRoute(plan.id))
      .set('Authorization', backofficeBearer(staff.id))
      .send({ priceAmount: 1800 })
      .expect(200);

    const [entry] = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(eq(backofficeAuditLogs.action, 'plans.update'));

    expect(entry.actorBackofficeUserId).toBe(staff.id);
    // Cross-tenant surface: a plan belongs to no organization.
    expect(entry.tenantId).toBeNull();
    expect(entry.entityId).toBe(plan.id);
    // "Growth went from $15 to $18" is the fact worth keeping — not just the end state.
    expect(entry.context).toMatchObject({ changed: { priceAmount: { from: 1500, to: 1800 } } });
    // `updatedAt` always differs and would otherwise appear in every single audit row.
    expect(Object.keys((entry.context as { changed: Record<string, unknown> }).changed)).toEqual(['priceAmount']);
    // The route is stored without its query string.
    expect(entry.route).toBe(`PATCH ${planRoute(plan.id)}`);
  });

  it('writes no audit row when the write was refused', async () => {
    const staff = await createBackofficeUser('finance');
    await seedPlans(ctx.db);
    const [free] = await ctx.db.select().from(plans).where(eq(plans.code, 'free'));

    await request(ctx.app.getHttpServer())
      .delete(planRoute(free.id))
      .set('Authorization', backofficeBearer(staff.id))
      .expect(409);

    // A rejected request must not leave a row claiming the catalog changed.
    const writes = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(eq(backofficeAuditLogs.action, 'plans.retire'));
    expect(writes).toHaveLength(0);
  });
});
