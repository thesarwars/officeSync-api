import './setup/env';

import { randomUUID } from 'crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { sign } from 'jsonwebtoken';
import request from 'supertest';

import { backofficeAuditLogs, backofficeUsers, billingHistory, plans, subscriptions, tenants } from '../../src/schema';
import type { PaginatedResponse } from '../../src/common/dto/pagination.dto';
import type {
  BillingEventDetail,
  BillingEventListItem,
} from '../../src/modules/back-office/billing/billing-events.service';
import type {
  SubscriptionOverviewRow,
  SubscriptionOverviewSummary,
} from '../../src/modules/back-office/billing/subscription-overview.service';
import { createTenant, createTenantWithUser } from './setup/factories';
import { bearer, body, createTestApp, errorBody, truncateAll, type TestContext } from './setup/test-app';

/** Local `overrides` typing mirror of `setup/factories.ts`'s `Insert<T>` — not exported there. */
type Insert<T extends { $inferInsert: unknown }> = T['$inferInsert'];

/** A shape narrow enough to assert on the redaction fixture used in scenario 10. */
interface RedactionTestPayload {
  data: {
    object: {
      client_secret?: unknown;
      api_key?: unknown;
      customer_email?: unknown;
      mystery_field?: unknown;
      card?: Record<string, unknown>;
    };
  };
}

/**
 * STORY-029 (cross-tenant subscription overview) + STORY-032 (platform billing-event
 * monitor + payload redaction) — the two EPIC-06 read-list APIs, proven against a real
 * app + real database. See:
 * - `subscription-overview.service.ts` / `billing-events.service.ts` / `payload-redaction.util.ts`
 * - STORY-029-subscription-overview-api.md / STORY-032-billing-event-monitor-api.md
 *
 * Follows `backoffice-authority.int-spec.ts` / `backoffice-auth.int-spec.ts`'s bootstrap
 * (`createTestApp` boots the real `AppModule`) and helper style (a `backofficeBearer`
 * signer + a thin row-factory per fixture, all closing over `ctx`).
 */
describe('STORY-029 + STORY-032 back-office billing lists', () => {
  let ctx: TestContext;

  const SUBSCRIPTIONS_ROUTE = '/back-office/billing/subscriptions';
  const SUBSCRIPTIONS_SUMMARY_ROUTE = '/back-office/billing/subscriptions/summary';
  const EVENTS_ROUTE = '/back-office/billing/events';
  const EVENT_TYPES_ROUTE = '/back-office/billing/events/event-types';
  const EVENTS_SUMMARY_ROUTE = '/back-office/billing/events/summary';
  const eventDetailRoute = (id: string) => `/back-office/billing/events/${id}`;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  // ---- Row factories, matching backoffice-authority.int-spec.ts's inline-helper style ----

  async function createBackofficeUser(overrides: Partial<Insert<typeof backofficeUsers>> = {}) {
    const [row] = await ctx.db
      .insert(backofficeUsers)
      .values({
        email: `staff-${randomUUID()}@officesync.test`,
        // Never a real hash — nothing here exercises login, only the token + row check.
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

  async function createPlan(overrides: Partial<Insert<typeof plans>> = {}) {
    const [row] = await ctx.db
      .insert(plans)
      .values({
        code: `plan-${randomUUID().slice(0, 8)}`,
        name: 'Test Plan',
        priceAmount: 1000,
        currency: 'USD',
        interval: 'month',
        active: true,
        ...overrides,
      })
      .returning();
    return row;
  }

  async function createSubscription(
    tenantId: string,
    planId: string,
    overrides: Partial<Insert<typeof subscriptions>> = {},
  ) {
    const [row] = await ctx.db
      .insert(subscriptions)
      .values({ tenantId, planId, status: 'active', ...overrides })
      .returning();
    return row;
  }

  /**
   * `payload` defaults to a minimal-but-valid Stripe-shaped event; pass a string via
   * `overrides.payload` to simulate a malformed (non-JSON) row.
   */
  async function createBillingEvent(
    tenantId: string,
    overrides: { eventType?: string; payload?: unknown; occurredAt?: Date; stripeEventId?: string } = {},
  ) {
    const eventType = overrides.eventType ?? 'invoice.paid';
    const payloadValue =
      overrides.payload === undefined
        ? { id: `evt_${randomUUID().slice(0, 8)}`, object: 'event', type: eventType, data: { object: {} } }
        : overrides.payload;
    const payloadText = typeof payloadValue === 'string' ? payloadValue : JSON.stringify(payloadValue);

    const [row] = await ctx.db
      .insert(billingHistory)
      .values({
        tenantId,
        eventType,
        stripeEventId: overrides.stripeEventId ?? `evt-${randomUUID().slice(0, 8)}`,
        // Same double-cast `WebhookService.handleEvent` uses: `payload` is a `text` column
        // whose `$type<Record<string, any>>()` is a compile-time-only lie (billing.schema.ts).
        payload: payloadText as unknown as Record<string, unknown>,
        occurredAt: overrides.occurredAt ?? new Date(),
      })
      .returning();
    return row;
  }

  async function searchSubscriptions(auth: string, q: string): Promise<SubscriptionOverviewRow[]> {
    const res = await request(ctx.server).get(SUBSCRIPTIONS_ROUTE).query({ q }).set('Authorization', auth);
    expect(res.status).toBe(200);
    return body<PaginatedResponse<SubscriptionOverviewRow>>(res).data.data;
  }

  // ===================== STORY-029 — subscription overview =====================

  it('1. Free workspaces appear: subscriptionStatus none, planCode free, normalizedMonthlyAmountCents 0; meta.total matches a direct count', async () => {
    const tenantFree = await createTenant(ctx.db);
    const plan = await createPlan();
    const tenantPaying = await createTenant(ctx.db);
    await createSubscription(tenantPaying.id, plan.id, { status: 'active' });

    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const res = await request(ctx.server).get(SUBSCRIPTIONS_ROUTE).set('Authorization', auth);
    expect(res.status).toBe(200);
    const payload = body<PaginatedResponse<SubscriptionOverviewRow>>(res).data;

    const freeRow = payload.data.find((row) => row.tenantId === tenantFree.id);
    expect(freeRow).toBeDefined();
    expect(freeRow).toMatchObject({
      subscriptionStatus: 'none',
      planCode: 'free',
      normalizedMonthlyAmountCents: 0,
    });

    const directCount = await ctx.db.select({ id: tenants.id }).from(tenants).where(isNull(tenants.deletedAt));
    expect(payload.meta.total).toBe(directCount.length);
    expect(payload.meta.total).toBe(2);
  });

  it('2. filters: status=past_due, status=none, planCode=pro, and a combination', async () => {
    const planBasic = await createPlan({ code: `basic-${randomUUID().slice(0, 8)}` });
    const planPro = await createPlan({ code: 'pro' });
    const planBusiness = await createPlan({ code: 'business' });

    const tenantPastDue = await createTenant(ctx.db);
    await createSubscription(tenantPastDue.id, planBasic.id, { status: 'past_due' });

    const tenantFree = await createTenant(ctx.db);

    const tenantActivePro = await createTenant(ctx.db);
    await createSubscription(tenantActivePro.id, planPro.id, { status: 'active' });

    const tenantActiveBusiness = await createTenant(ctx.db);
    await createSubscription(tenantActiveBusiness.id, planBusiness.id, { status: 'active' });

    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    async function idsFor(query: Record<string, string>): Promise<string[]> {
      const res = await request(ctx.server).get(SUBSCRIPTIONS_ROUTE).query(query).set('Authorization', auth);
      expect(res.status).toBe(200);
      return body<PaginatedResponse<SubscriptionOverviewRow>>(res)
        .data.data.map((row) => row.tenantId)
        .sort();
    }

    expect(await idsFor({ status: 'past_due' })).toEqual([tenantPastDue.id].sort());
    expect(await idsFor({ status: 'none' })).toEqual([tenantFree.id].sort());
    expect(await idsFor({ planCode: 'pro' })).toEqual([tenantActivePro.id].sort());
    expect(await idsFor({ status: 'active', planCode: 'pro' })).toEqual([tenantActivePro.id].sort());
  });

  it('3. search: workspace name, payer email, stripeCustomerId; a % term is matched literally', async () => {
    const base = randomUUID().slice(0, 8);
    const plan = await createPlan();

    const tenantByName = await createTenant(ctx.db, { name: `NameMatch-${base}` });

    const { tenant: tenantByEmail } = await createTenantWithUser(ctx.db, { email: `emailmatch-${base}@example.test` });

    const tenantByStripe = await createTenant(ctx.db);
    await createSubscription(tenantByStripe.id, plan.id, { stripeCustomerId: `cus_stripematch_${base}` });

    const tenantPercent = await createTenant(ctx.db, { name: `PctSearch50%Alpha-${base}` });
    const tenantNoPercent = await createTenant(ctx.db, { name: `PctSearch50XAlpha-${base}` });
    void tenantNoPercent;

    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    expect((await searchSubscriptions(auth, `NameMatch-${base}`)).map((r) => r.tenantId)).toEqual([tenantByName.id]);
    expect((await searchSubscriptions(auth, `emailmatch-${base}`)).map((r) => r.tenantId)).toEqual([tenantByEmail.id]);
    expect((await searchSubscriptions(auth, `cus_stripematch_${base}`)).map((r) => r.tenantId)).toEqual([
      tenantByStripe.id,
    ]);

    // Literal '%': if the term were used as a wildcard, "50XAlpha" would also match "50%Alpha".
    expect((await searchSubscriptions(auth, '50%Alpha')).map((r) => r.tenantId)).toEqual([tenantPercent.id]);
  });

  it('4. pagination: meta is correct, limit=1000 is capped/rejected, page 2 does not repeat page 1', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const base = Date.now();
    for (let i = 0; i < 5; i++) {
      await createTenant(ctx.db, { createdAt: new Date(base + i * 60_000) });
    }

    const page1Res = await request(ctx.server)
      .get(SUBSCRIPTIONS_ROUTE)
      .query({ page: 1, limit: 2 })
      .set('Authorization', auth);
    expect(page1Res.status).toBe(200);
    const page1 = body<PaginatedResponse<SubscriptionOverviewRow>>(page1Res).data;
    expect(page1.meta).toMatchObject({
      page: 1,
      limit: 2,
      total: 5,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(page1.data).toHaveLength(2);

    const page2Res = await request(ctx.server)
      .get(SUBSCRIPTIONS_ROUTE)
      .query({ page: 2, limit: 2 })
      .set('Authorization', auth);
    const page2 = body<PaginatedResponse<SubscriptionOverviewRow>>(page2Res).data;
    expect(page2.meta).toMatchObject({ page: 2, limit: 2, total: 5, hasNextPage: true, hasPreviousPage: true });
    expect(page2.data).toHaveLength(2);

    const page1Ids = new Set(page1.data.map((r) => r.tenantId));
    for (const row of page2.data) expect(page1Ids.has(row.tenantId)).toBe(false);

    const page3Res = await request(ctx.server)
      .get(SUBSCRIPTIONS_ROUTE)
      .query({ page: 3, limit: 2 })
      .set('Authorization', auth);
    const page3 = body<PaginatedResponse<SubscriptionOverviewRow>>(page3Res).data;
    expect(page3.data).toHaveLength(1);
    expect(page3.meta.hasNextPage).toBe(false);

    const overLimitRes = await request(ctx.server)
      .get(SUBSCRIPTIONS_ROUTE)
      .query({ limit: 1000 })
      .set('Authorization', auth);
    expect(overLimitRes.status).toBe(400);
  });

  it('5. normalized amount: yearly reports round(yearly/12), a discounted plan reports the discounted figure, Free reports 0', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const yearlyPlan = await createPlan({ interval: 'year', priceAmount: 999, priceAmountYearly: 1000 });
    const tenantYearly = await createTenant(ctx.db);
    await createSubscription(tenantYearly.id, yearlyPlan.id, { status: 'active' });

    const discountPlan = await createPlan({ interval: 'month', priceAmount: 2000, discountPercent: 25 });
    const tenantDiscount = await createTenant(ctx.db);
    await createSubscription(tenantDiscount.id, discountPlan.id, { status: 'active' });

    const tenantFree = await createTenant(ctx.db);

    const res = await request(ctx.server).get(SUBSCRIPTIONS_ROUTE).query({ limit: 100 }).set('Authorization', auth);
    expect(res.status).toBe(200);
    const rows = body<PaginatedResponse<SubscriptionOverviewRow>>(res).data.data;
    const byId = new Map(rows.map((row) => [row.tenantId, row]));

    expect(byId.get(tenantYearly.id)?.normalizedMonthlyAmountCents).toBe(83); // round(1000 / 12)
    expect(byId.get(tenantDiscount.id)?.normalizedMonthlyAmountCents).toBe(1500); // 2000 * (1 - 0.25)
    expect(byId.get(tenantFree.id)?.normalizedMonthlyAmountCents).toBe(0);
  });

  it('5b. out-of-range plan data can never produce a negative or NaN amount, on the row or in the summary', async () => {
    // `plans.discount_percent` and `plans.price_amount` carry no CHECK constraint, and plans are
    // edited straight in the database this phase (KAD-05) — so a mistyped 150% discount is an
    // operator error, not a hypothetical. This exercises the SQL expression that actually serves
    // the value; the JS mirror in the service is test-only and proves nothing about this path.
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const overDiscount = await createPlan({ interval: 'month', priceAmount: 2000, discountPercent: 150 });
    const tenantOver = await createTenant(ctx.db);
    await createSubscription(tenantOver.id, overDiscount.id, { status: 'active' });

    const negativeDiscount = await createPlan({ interval: 'month', priceAmount: 2000, discountPercent: -50 });
    const tenantNegative = await createTenant(ctx.db);
    await createSubscription(tenantNegative.id, negativeDiscount.id, { status: 'active' });

    const negativePrice = await createPlan({ interval: 'month', priceAmount: -500 });
    const tenantNegativePrice = await createTenant(ctx.db);
    await createSubscription(tenantNegativePrice.id, negativePrice.id, { status: 'active' });

    const yearlyNoYearlyPrice = await createPlan({ interval: 'year', priceAmount: 1200, priceAmountYearly: null });
    const tenantYearlyFallback = await createTenant(ctx.db);
    await createSubscription(tenantYearlyFallback.id, yearlyNoYearlyPrice.id, { status: 'active' });

    const res = await request(ctx.server).get(SUBSCRIPTIONS_ROUTE).query({ limit: 100 }).set('Authorization', auth);
    expect(res.status).toBe(200);
    const rows = body<PaginatedResponse<SubscriptionOverviewRow>>(res).data.data;
    const byId = new Map(rows.map((row) => [row.tenantId, row]));

    // 150% off clamps to 100% off, not to a negative price.
    expect(byId.get(tenantOver.id)?.normalizedMonthlyAmountCents).toBe(0);
    // A negative discount clamps to 0% off rather than inflating the price.
    expect(byId.get(tenantNegative.id)?.normalizedMonthlyAmountCents).toBe(2000);
    expect(byId.get(tenantNegativePrice.id)?.normalizedMonthlyAmountCents).toBe(0);
    // A yearly plan with no yearly price falls back to the monthly figure.
    expect(byId.get(tenantYearlyFallback.id)?.normalizedMonthlyAmountCents).toBe(1200);

    for (const row of rows) {
      expect(Number.isFinite(row.normalizedMonthlyAmountCents)).toBe(true);
      expect(row.normalizedMonthlyAmountCents).toBeGreaterThanOrEqual(0);
    }

    // The summary sums the same expression, so a negative row would poison a currency bucket.
    const summaryRes = await request(ctx.server).get(SUBSCRIPTIONS_SUMMARY_ROUTE).set('Authorization', auth);
    expect(summaryRes.status).toBe(200);
    const summary = body<SubscriptionOverviewSummary>(summaryRes).data;
    for (const bucket of summary.normalizedMonthlyByCurrency) {
      expect(bucket.amountCents).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(bucket.amountCents)).toBe(true);
    }
  });

  it('6. currency grouping: two currencies produce two entries and no blended total field exists', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const planUsd = await createPlan({ currency: 'USD', priceAmount: 1000 });
    const tenantUsd = await createTenant(ctx.db);
    await createSubscription(tenantUsd.id, planUsd.id, { status: 'active' });

    const planEur = await createPlan({ currency: 'EUR', priceAmount: 2000 });
    const tenantEur = await createTenant(ctx.db);
    await createSubscription(tenantEur.id, planEur.id, { status: 'active' });

    const res = await request(ctx.server).get(SUBSCRIPTIONS_SUMMARY_ROUTE).set('Authorization', auth);
    expect(res.status).toBe(200);
    const summary = body<SubscriptionOverviewSummary>(res).data;

    // Positively enumerate the allowed keys — proves no blended/combined-total field exists
    // anywhere in the response, not just that we didn't happen to read one.
    expect(Object.keys(summary).sort()).toEqual(
      [
        'atRiskOrganizations',
        'byPlan',
        'byStatus',
        'cancelingAtPeriodEnd',
        'normalizedMonthlyByCurrency',
        'payingOrganizations',
        'totalOrganizations',
      ].sort(),
    );

    expect(summary.normalizedMonthlyByCurrency).toHaveLength(2);
    const byCurrency = new Map(summary.normalizedMonthlyByCurrency.map((c) => [c.currency, c]));
    expect(byCurrency.get('USD')).toMatchObject({ amountCents: 1000, organizations: 1 });
    expect(byCurrency.get('EUR')).toMatchObject({ amountCents: 2000, organizations: 1 });
  });

  it('7. summary agrees with the list under identical filters', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const plan = await createPlan();
    for (let i = 0; i < 3; i++) {
      const t = await createTenant(ctx.db);
      await createSubscription(t.id, plan.id, { status: 'active' });
    }
    const canceled = await createTenant(ctx.db);
    await createSubscription(canceled.id, plan.id, { status: 'canceled' });

    const listRes = await request(ctx.server)
      .get(SUBSCRIPTIONS_ROUTE)
      .query({ status: 'active' })
      .set('Authorization', auth);
    const summaryRes = await request(ctx.server)
      .get(SUBSCRIPTIONS_SUMMARY_ROUTE)
      .query({ status: 'active' })
      .set('Authorization', auth);

    expect(listRes.status).toBe(200);
    expect(summaryRes.status).toBe(200);

    const listMeta = body<PaginatedResponse<SubscriptionOverviewRow>>(listRes).data.meta;
    const summary = body<SubscriptionOverviewSummary>(summaryRes).data;

    expect(listMeta.total).toBe(3);
    expect(summary.totalOrganizations).toBe(listMeta.total);
  });

  it('8. sort allow-list: an unsafe sortBy falls back to createdAt desc and returns 200', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const base = Date.now();
    const older = await createTenant(ctx.db, { createdAt: new Date(base) });
    const newer = await createTenant(ctx.db, { createdAt: new Date(base + 60_000) });

    const res = await request(ctx.server)
      .get(SUBSCRIPTIONS_ROUTE)
      .query({ sortBy: '; drop table tenants;--' })
      .set('Authorization', auth);

    expect(res.status).toBe(200);
    const rows = body<PaginatedResponse<SubscriptionOverviewRow>>(res).data.data;
    expect(rows.map((r) => r.tenantId)).toEqual([newer.id, older.id]); // createdAt desc, the fallback

    const stillThere = await ctx.db.select({ id: tenants.id }).from(tenants);
    expect(stillThere).toHaveLength(2); // the table is intact, not dropped
  });

  // ===================== STORY-032 — billing event monitor =====================

  it('9. feed + severity: payment_failed=error, subscription.deleted=warning, benign=info; newest first', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);

    const base = Date.now();
    const evtFailed = await createBillingEvent(tenant.id, {
      eventType: 'invoice.payment_failed',
      occurredAt: new Date(base),
    });
    const evtDeleted = await createBillingEvent(tenant.id, {
      eventType: 'customer.subscription.deleted',
      occurredAt: new Date(base + 1000),
    });
    const evtBenign = await createBillingEvent(tenant.id, {
      eventType: 'invoice.paid',
      occurredAt: new Date(base + 2000),
    });

    const res = await request(ctx.server).get(EVENTS_ROUTE).set('Authorization', auth);
    expect(res.status).toBe(200);
    const rows = body<PaginatedResponse<BillingEventListItem>>(res).data.data;

    expect(rows.map((r) => r.id)).toEqual([evtBenign.id, evtDeleted.id, evtFailed.id]);
    expect(rows.find((r) => r.id === evtFailed.id)?.severity).toBe('error');
    expect(rows.find((r) => r.id === evtDeleted.id)?.severity).toBe('warning');
    expect(rows.find((r) => r.id === evtBenign.id)?.severity).toBe('info');
  });

  it('9b. inclusive `to`: a date-only bound covers the whole day, alone and paired with a same-day `from` (STORY-031 shared fix)', async () => {
    // `billing-events.service.ts` shares `parseRangeBound` with the activity timeline: a
    // date-only value parses to midnight UTC, and before the fix an inclusive `?to=2026-05-01`
    // therefore excluded every event on that day after 00:00:00.
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);

    const DAY_ONLY = '2026-05-01';
    const midnight = await createBillingEvent(tenant.id, { occurredAt: new Date(`${DAY_ONLY}T00:00:00.000Z`) });
    const midday = await createBillingEvent(tenant.id, { occurredAt: new Date(`${DAY_ONLY}T12:00:00.000Z`) });
    const lastSecond = await createBillingEvent(tenant.id, { occurredAt: new Date(`${DAY_ONLY}T23:59:59.000Z`) });
    // One millisecond into the next day — proves the inclusive bound stops at end-of-day rather
    // than reading forever.
    const nextDay = await createBillingEvent(tenant.id, { occurredAt: new Date('2026-05-02T00:00:00.001Z') });

    const withinTheDay = [midnight.id, midday.id, lastSecond.id].sort();

    const toOnlyRes = await request(ctx.server)
      .get(EVENTS_ROUTE)
      .query({ to: DAY_ONLY, limit: 100 })
      .set('Authorization', auth);
    expect(toOnlyRes.status).toBe(200);
    const toOnlyIds = body<PaginatedResponse<BillingEventListItem>>(toOnlyRes)
      .data.data.map((r) => r.id)
      .filter((id) => [midnight.id, midday.id, lastSecond.id, nextDay.id].includes(id));
    expect(toOnlyIds.sort()).toEqual(withinTheDay);

    const fromAndToRes = await request(ctx.server)
      .get(EVENTS_ROUTE)
      .query({ from: DAY_ONLY, to: DAY_ONLY, limit: 100 })
      .set('Authorization', auth);
    expect(fromAndToRes.status).toBe(200);
    expect(
      body<PaginatedResponse<BillingEventListItem>>(fromAndToRes)
        .data.data.map((r) => r.id)
        .sort(),
    ).toEqual(withinTheDay);

    // Each of these is a valid ISO 8601 date string that `new Date()` cannot parse — before the
    // fix it reached Drizzle as an Invalid Date and 500'd instead of 400ing.
    for (const query of [{ from: '2026-366' }, { from: '2026-W53' }, { to: '20260231' }]) {
      const res = await request(ctx.server).get(EVENTS_ROUTE).query(query).set('Authorization', auth);
      expect(res.status).toBe(400);
    }
  });

  it('10. redaction over HTTP: secrets/PII/card/unknown key never reach the response body', async () => {
    const staff = await createBackofficeUser({ role: 'support' }); // support holds events.payload.read
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);

    const SECRET_SENTINEL = 'sk_test_secret_should_not_leak_12345';
    const NESTED_API_KEY_SENTINEL = 'ak_nested_should_not_leak_67890';
    const EMAIL_SENTINEL = 'realuser@example.com';
    const MYSTERY_SENTINEL = 'mystery-value-should-not-leak';
    const CARD_NUMBER_SENTINEL = '4111111111111111';
    const CARD_FINGERPRINT_SENTINEL = 'fingerprint_should_not_leak_abcxyz';

    const event = await createBillingEvent(tenant.id, {
      eventType: 'customer.subscription.updated',
      payload: {
        id: `evt_${randomUUID().slice(0, 8)}`,
        object: 'event',
        type: 'customer.subscription.updated',
        created: Math.floor(Date.now() / 1000),
        data: {
          object: {
            id: 'sub_test',
            object: 'subscription',
            status: 'active',
            client_secret: SECRET_SENTINEL,
            api_key: NESTED_API_KEY_SENTINEL,
            customer_email: EMAIL_SENTINEL,
            mystery_field: MYSTERY_SENTINEL,
            card: {
              brand: 'visa',
              last4: '4242',
              exp_month: 12,
              exp_year: 2030,
              number: CARD_NUMBER_SENTINEL,
              fingerprint: CARD_FINGERPRINT_SENTINEL,
            },
          },
        },
      },
    });

    const res = await request(ctx.server).get(eventDetailRoute(event.id)).set('Authorization', auth);
    expect(res.status).toBe(200);

    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain(SECRET_SENTINEL);
    expect(raw).not.toContain(NESTED_API_KEY_SENTINEL);
    expect(raw).not.toContain(EMAIL_SENTINEL);
    expect(raw).not.toContain(MYSTERY_SENTINEL);
    expect(raw).not.toContain('mystery_field');
    expect(raw).not.toContain(CARD_NUMBER_SENTINEL);
    expect(raw).not.toContain(CARD_FINGERPRINT_SENTINEL);

    const detail = body<BillingEventDetail>(res).data;
    const payload = detail.payload as RedactionTestPayload;
    expect(payload.data.object.client_secret).toBe('[redacted]');
    expect(payload.data.object.api_key).toBe('[redacted]');
    expect(payload.data.object.customer_email).toBe('r***@example.com');
    expect(payload.data.object.mystery_field).toBeUndefined();
    expect(payload.data.object.card).toEqual({ brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 });
  });

  it('11. malformed payload: 200 with payloadUnparseable true, not a 500', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    const event = await createBillingEvent(tenant.id, { payload: 'not json' });

    const res = await request(ctx.server).get(eventDetailRoute(event.id)).set('Authorization', auth);
    expect(res.status).toBe(200);
    const detail = body<BillingEventDetail>(res).data;
    expect(detail.payloadUnparseable).toBe(true);
    expect(detail.payload).toBeNull();
  });

  it('12. permission split: read_only 200 on events / 403 on events/:id; finance 200 on both; 403 names no permission', async () => {
    const readOnly = await createBackofficeUser({ role: 'read_only' });
    const finance = await createBackofficeUser({ role: 'finance' });
    const readOnlyAuth = backofficeBearer(readOnly.id);
    const financeAuth = backofficeBearer(finance.id);

    const tenant = await createTenant(ctx.db);
    const event = await createBillingEvent(tenant.id);

    const readOnlyList = await request(ctx.server).get(EVENTS_ROUTE).set('Authorization', readOnlyAuth);
    expect(readOnlyList.status).toBe(200);

    const readOnlyDetail = await request(ctx.server).get(eventDetailRoute(event.id)).set('Authorization', readOnlyAuth);
    expect(readOnlyDetail.status).toBe(403);
    const forbidden = errorBody(readOnlyDetail);
    expect(forbidden.message).toBe('Back-office access required');
    expect(forbidden.message.toLowerCase()).not.toContain('permission');
    expect(forbidden.message).not.toContain('events.payload.read');

    const financeList = await request(ctx.server).get(EVENTS_ROUTE).set('Authorization', financeAuth);
    expect(financeList.status).toBe(200);

    const financeDetail = await request(ctx.server).get(eventDetailRoute(event.id)).set('Authorization', financeAuth);
    expect(financeDetail.status).toBe(200);
  });

  it('13. an event whose tenant is soft-deleted still lists, marked tenantDeleted true', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    await ctx.db.update(tenants).set({ deletedAt: new Date() }).where(eq(tenants.id, tenant.id));
    const event = await createBillingEvent(tenant.id);

    const res = await request(ctx.server).get(EVENTS_ROUTE).set('Authorization', auth);
    expect(res.status).toBe(200);
    const rows = body<PaginatedResponse<BillingEventListItem>>(res).data.data;
    const row = rows.find((r) => r.id === event.id);

    expect(row).toBeDefined();
    expect(row?.tenantDeleted).toBe(true);
    expect(row?.tenantId).toBe(tenant.id);
    expect(row?.workspaceName).toBe(tenant.name);
  });

  it('14. audit: list reads write a null-tenant row; the detail read writes the event tenant_id', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    const event = await createBillingEvent(tenant.id);

    expect((await request(ctx.server).get(SUBSCRIPTIONS_ROUTE).set('Authorization', auth)).status).toBe(200);
    expect((await request(ctx.server).get(EVENTS_ROUTE).set('Authorization', auth)).status).toBe(200);
    expect((await request(ctx.server).get(eventDetailRoute(event.id)).set('Authorization', auth)).status).toBe(200);

    const subscriptionsAudit = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(
        and(
          eq(backofficeAuditLogs.actorBackofficeUserId, staff.id),
          eq(backofficeAuditLogs.action, 'billing.subscriptions.list'),
        ),
      );
    expect(subscriptionsAudit).toHaveLength(1);
    expect(subscriptionsAudit[0].tenantId).toBeNull();

    const eventsListAudit = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(
        and(
          eq(backofficeAuditLogs.actorBackofficeUserId, staff.id),
          eq(backofficeAuditLogs.action, 'billing.events.list'),
        ),
      );
    expect(eventsListAudit).toHaveLength(1);
    expect(eventsListAudit[0].tenantId).toBeNull();

    const eventDetailAudit = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(
        and(
          eq(backofficeAuditLogs.actorBackofficeUserId, staff.id),
          eq(backofficeAuditLogs.action, 'billing.events.read'),
        ),
      );
    expect(eventDetailAudit).toHaveLength(1);
    expect(eventDetailAudit[0].tenantId).toBe(tenant.id);
  });

  it('15. authority: a real customer JWT gets 401 on every one of the six routes', async () => {
    const { auth } = await createTenantWithUser(ctx.db, { role: 'owner' });

    const routes = [
      SUBSCRIPTIONS_ROUTE,
      SUBSCRIPTIONS_SUMMARY_ROUTE,
      EVENTS_ROUTE,
      EVENT_TYPES_ROUTE,
      EVENTS_SUMMARY_ROUTE,
      eventDetailRoute(randomUUID()),
    ];

    for (const route of routes) {
      const res = await request(ctx.server).get(route).set('Authorization', bearer(auth));
      expect(res.status).toBe(401);
      expect(errorBody(res).message).toBe('Back-office authentication required');
    }
  });
});
