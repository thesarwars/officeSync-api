import './setup/env';

import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import { sign } from 'jsonwebtoken';
import request from 'supertest';

import { backofficeAuditLogs, backofficeUsers, billingHistory, plans } from '../../src/schema';
import { LIST_SAFETY_CEILING } from '../../src/common/constants/list-limits';
import { BACKOFFICE_ROLE_PERMISSIONS } from '../../src/modules/back-office/backoffice-permissions.constants';
import type { BackofficeRole } from '../../src/modules/back-office/schema/backoffice-user.schema';
import type { ActivityItem, ActivityKind } from '../../src/modules/back-office/billing/activity-mapper';
import type { ActivityListResponse } from '../../src/modules/back-office/billing/subscription-activity.service';
import { createProject, createTask, createTenant, createTenantWithUser } from './setup/factories';
import { bearer, body, createTestApp, errorBody, truncateAll, type TestContext } from './setup/test-app';

/** Local `overrides` typing mirror of `setup/factories.ts`'s `Insert<T>` — not exported there. */
type Insert<T extends { $inferInsert: unknown }> = T['$inferInsert'];

/**
 * The service returns `Date`s; JSON turns every one of them into an ISO string on the way out.
 * Mapping the exported `ActivityItem` through this keeps the assertions typed against the real
 * contract — one shape, declared once in `activity-mapper.ts` — instead of a hand-copied mirror
 * that would silently stop matching the day a field is added.
 */
type Serialized<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Serialized<U>[]
    : T extends object
      ? { [K in keyof T]: Serialized<T[K]> }
      : T;

/**
 * `ActivityListResponse`, not the bare `PaginatedResponse<ActivityItem>`: the route's `meta`
 * carries `truncated` (STORY-031 defect #2) on top of the ordinary pagination fields, and typing
 * assertions against the real response contract is what makes an accidental drop of that field a
 * compile error here rather than a silently-passing `any`.
 */
type ActivityListBody = Serialized<ActivityListResponse>;
type ActivityRow = Serialized<ActivityItem>;

// ---- Stripe fixture constants (see activity-mapper.spec.ts for the captured full event) ----

const PRICE_PRO_MONTHLY = 'price_int031_pro_monthly';
const PRICE_PRO_YEARLY = 'price_int031_pro_yearly';
const PRICE_BUSINESS_MONTHLY = 'price_int031_business_month';
const PRICE_RETIRED_STARTER = 'price_int031_retired_starter';

const SUBSCRIPTION_ID = 'sub_1SQe0Int031Fixture';
const SUBSCRIPTION_ITEM_ID = 'si_TQe0Int031Fx';
const CUSTOMER_ID = 'cus_TQe0Int031Fx';

/** 2026-06-21T00:00:00Z → 2026-07-21T00:00:00Z, the fixture subscription's billing period. */
const PERIOD_START_EPOCH = 1_782_000_000;
const PERIOD_END_EPOCH = 1_784_592_000;

const T0 = Date.parse('2026-05-01T00:00:00.000Z');
const DAY = 86_400_000;
/** `occurred_at` for row `n`, oldest first — so a larger `n` is newer. */
const at = (n: number): Date => new Date(T0 + n * DAY);

/**
 * STORY-031 (per-organization subscription activity timeline) — the endpoint, proven against a
 * real app + real database. See:
 * - `subscription-activity.service.ts` / `activity-mapper.ts` / `back-office-billing.controller.ts`
 * - STORY-031-subscription-activity-api.md
 *
 * Same bootstrap and helper style as `backoffice-organization-billing.int-spec.ts` (STORY-030's
 * suite): `createTestApp` boots the real `AppModule`, `truncateAll` between tests, a
 * `backofficeBearer` signer plus thin inline row factories.
 *
 * The mapper's own derivations (story scenarios 1-7) are proven without a database in
 * `src/modules/back-office/billing/activity-mapper.spec.ts`. What can only be proven here is
 * everything the *query* decides: ordering and paging stability, one-for-one completeness with
 * `billing_history`, the filters — and above all `meta.total` on a `kind`-filtered page, since
 * `kind` is derived from the payload in JS and cannot be counted in SQL at all.
 *
 * No Stripe stub is needed: unlike STORY-030's detail page, this route makes no Stripe call.
 * `getOrCreateCustomer`-style writes are impossible here because nothing in the read path
 * touches the SDK.
 */
describe('STORY-031 back-office subscription activity timeline', () => {
  let ctx: TestContext;

  const activityRoute = (tenantId: string) => `/back-office/billing/organizations/${tenantId}/activity`;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  // ---- Row factories ----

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

  /**
   * The plan catalog the price → plan map is built from. Inserted directly rather than through
   * `seedPlans` because that seed carries no Stripe price ids, and the price ids are the entire
   * mechanism by which a `plan.changed` line learns both plan codes.
   *
   * The retired row is soft-deleted on purpose: a two-year-old upgrade event points at whatever
   * price was live then, and the service loads deleted plans precisely so that history keeps
   * reading as a plan name instead of a bare price id.
   */
  async function seedPlanCatalog() {
    await ctx.db.insert(plans).values([
      {
        code: 'pro',
        name: 'Pro',
        priceAmount: 1000,
        currency: 'USD',
        interval: 'month',
        stripePriceIdMonthly: PRICE_PRO_MONTHLY,
        stripePriceIdYearly: PRICE_PRO_YEARLY,
      },
      {
        code: 'business',
        name: 'Business',
        priceAmount: 2500,
        currency: 'USD',
        interval: 'month',
        stripePriceIdMonthly: PRICE_BUSINESS_MONTHLY,
      },
      {
        code: 'starter-retired',
        name: 'Starter (retired)',
        priceAmount: 500,
        currency: 'USD',
        interval: 'month',
        stripePriceIdMonthly: PRICE_RETIRED_STARTER,
        active: false,
        deletedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);
  }

  /**
   * One `billing_history` row. `payload` is written exactly as `WebhookService.handleEvent`
   * writes it — the whole Stripe event, `JSON.stringify`d into a `text` column — so these rows
   * are indistinguishable from webhook-written ones. Pass a string to plant a malformed
   * payload, or `null` for a NULL column.
   */
  async function createBillingEvent(
    tenantId: string,
    args: {
      eventType: string;
      object?: unknown;
      previousAttributes?: unknown;
      payload?: unknown;
      occurredAt: Date;
      /** Explicit primary key, so a test can control the `id` tiebreaker's outcome. */
      id?: string;
    },
  ) {
    // `args.payload` overrides the whole column verbatim (a malformed string, or `null`);
    // otherwise a well-formed Stripe event is assembled and stringified.
    const wellFormed = {
      id: `evt_${randomUUID().slice(0, 12)}`,
      object: 'event',
      api_version: '2026-06-24.dahlia',
      created: Math.floor(args.occurredAt.getTime() / 1000),
      livemode: false,
      type: args.eventType,
      data:
        args.previousAttributes === undefined
          ? { object: args.object ?? {} }
          : { object: args.object ?? {}, previous_attributes: args.previousAttributes },
    };
    const payloadText: string | null =
      args.payload === undefined
        ? JSON.stringify(wellFormed)
        : typeof args.payload === 'string'
          ? args.payload
          : args.payload === null
            ? null
            : JSON.stringify(args.payload);

    const [row] = await ctx.db
      .insert(billingHistory)
      .values({
        ...(args.id === undefined ? {} : { id: args.id }),
        tenantId,
        eventType: args.eventType,
        stripeEventId: `evt-${randomUUID()}`,
        // Same double-cast `WebhookService.handleEvent` uses: `payload` is a `text` column whose
        // `$type<Record<string, any>>()` is a compile-time-only lie (billing.schema.ts).
        payload: payloadText as unknown as Record<string, unknown>,
        occurredAt: args.occurredAt,
      })
      .returning();
    return row;
  }

  // ---- Stripe object builders (the dahlia shape: period lives on the item) ----

  function subscriptionItem(priceId: string, periodStart = PERIOD_START_EPOCH, periodEnd = PERIOD_END_EPOCH) {
    return {
      id: SUBSCRIPTION_ITEM_ID,
      object: 'subscription_item',
      current_period_start: periodStart,
      current_period_end: periodEnd,
      price: { id: priceId, object: 'price', currency: 'usd', recurring: { interval: 'month' } },
      quantity: 1,
      subscription: SUBSCRIPTION_ID,
    };
  }

  function subscriptionObject(args: { priceId?: string; status?: string; cancelAtPeriodEnd?: boolean } = {}) {
    return {
      id: SUBSCRIPTION_ID,
      object: 'subscription',
      cancel_at: null,
      cancel_at_period_end: args.cancelAtPeriodEnd ?? false,
      customer: CUSTOMER_ID,
      items: { object: 'list', data: [subscriptionItem(args.priceId ?? PRICE_PRO_MONTHLY)], has_more: false },
      status: args.status ?? 'active',
    };
  }

  function invoiceObject(args: { amountDue?: number; amountPaid?: number; currency?: string; number?: string } = {}) {
    return {
      id: `in_${randomUUID().slice(0, 12)}`,
      object: 'invoice',
      amount_due: args.amountDue ?? 2500,
      amount_paid: args.amountPaid ?? 2500,
      currency: args.currency ?? 'usd',
      customer: CUSTOMER_ID,
      hosted_invoice_url: 'https://invoice.stripe.com/i/acct_1SQe0Int031/test_YWNjdF8xU1FlMEludDAzMQ',
      number: args.number ?? 'OFFICESYNC-0031',
      subscription: SUBSCRIPTION_ID,
    };
  }

  // ---- Request helpers ----

  async function getActivity(
    auth: string,
    tenantId: string,
    query: Record<string, string | string[] | number> = {},
  ): Promise<ActivityListBody> {
    const res = await request(ctx.server).get(activityRoute(tenantId)).query(query).set('Authorization', auth);
    expect(res.status).toBe(200);
    return body<ActivityListBody>(res).data;
  }

  /** Walks every page at `limit`, returning the items in the order the API handed them over. */
  async function pageThrough(
    auth: string,
    tenantId: string,
    limit: number,
    query: Record<string, string | string[] | number> = {},
  ): Promise<{ items: ActivityRow[]; totals: number[]; totalPages: number[] }> {
    const items: ActivityRow[] = [];
    const totals: number[] = [];
    const totalPages: number[] = [];

    let page = 1;
    for (;;) {
      const result = await getActivity(auth, tenantId, { ...query, page, limit });
      totals.push(result.meta.total);
      totalPages.push(result.meta.totalPages);
      items.push(...result.data);

      if (!result.meta.hasNextPage) break;
      page += 1;
      // A runaway guard: without it a `hasNextPage` bug would hang the suite rather than fail it.
      if (page > 50) throw new Error('paged past 50 pages — hasNextPage never went false');
    }

    return { items, totals, totalPages };
  }

  /**
   * The fixture the filter and pagination scenarios share: one organization with 5
   * `customer.subscription.updated` rows of which **only 2** are genuinely `plan.changed`, plus
   * four rows of other types (one of them an event no mapper case narrates).
   *
   * Ordered oldest → newest by `occurred_at`, so `at(9)` is the newest row.
   */
  async function seedNarrative(tenantId: string) {
    await seedPlanCatalog();

    const upgrade = await createBillingEvent(tenantId, {
      eventType: 'customer.subscription.updated',
      object: subscriptionObject({ priceId: PRICE_BUSINESS_MONTHLY }),
      previousAttributes: { items: { object: 'list', data: [subscriptionItem(PRICE_PRO_MONTHLY)] } },
      occurredAt: at(3),
    });
    const downgrade = await createBillingEvent(tenantId, {
      eventType: 'customer.subscription.updated',
      object: subscriptionObject({ priceId: PRICE_PRO_MONTHLY }),
      previousAttributes: { items: { object: 'list', data: [subscriptionItem(PRICE_BUSINESS_MONTHLY)] } },
      occurredAt: at(8),
    });
    // The three `customer.subscription.updated` rows that are NOT plan changes — the rows a
    // SQL-narrowed-but-unfiltered `count(*)` would wrongly include in `meta.total`.
    const wentPastDue = await createBillingEvent(tenantId, {
      eventType: 'customer.subscription.updated',
      object: subscriptionObject({ status: 'past_due' }),
      previousAttributes: { status: 'active' },
      occurredAt: at(5),
    });
    const renewed = await createBillingEvent(tenantId, {
      eventType: 'customer.subscription.updated',
      object: subscriptionObject(),
      previousAttributes: {
        items: {
          object: 'list',
          data: [subscriptionItem(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH - 2_592_000, PERIOD_START_EPOCH)],
        },
      },
      occurredAt: at(6),
    });
    const cancelScheduled = await createBillingEvent(tenantId, {
      eventType: 'customer.subscription.updated',
      object: subscriptionObject({ cancelAtPeriodEnd: true }),
      previousAttributes: { cancel_at_period_end: false },
      occurredAt: at(9),
    });

    const started = await createBillingEvent(tenantId, {
      eventType: 'customer.subscription.created',
      object: subscriptionObject({ priceId: PRICE_PRO_MONTHLY }),
      occurredAt: at(1),
    });
    const paid = await createBillingEvent(tenantId, {
      eventType: 'invoice.paid',
      object: invoiceObject({ amountDue: 1000, amountPaid: 1000 }),
      occurredAt: at(2),
    });
    const failed = await createBillingEvent(tenantId, {
      eventType: 'invoice.payment_failed',
      object: invoiceObject({ amountDue: 2500, amountPaid: 0, currency: 'eur', number: 'OFFICESYNC-0032' }),
      occurredAt: at(4),
    });
    // An event type `WebhookService.handleEvent` has no case for and the mapper does not
    // narrate: EPIC-04 records it for completeness and the feed must still return it.
    const unnarrated = await createBillingEvent(tenantId, {
      eventType: 'charge.refunded',
      object: { id: 'ch_1SQe0Int031', object: 'charge', amount: 2500, currency: 'usd' },
      occurredAt: at(7),
    });

    return { upgrade, downgrade, wentPastDue, renewed, cancelScheduled, started, paid, failed, unnarrated };
  }

  // ===================== Scenario 8 — ordering + paging stability =====================

  it('8. Ordering + stability — newest first, and two rows sharing an occurred_at neither repeat nor vanish across page boundaries', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    await seedPlanCatalog();

    // Three distinctly-timed rows plus a Stripe webhook batch: three events written with the
    // *same* `occurred_at`, which is what makes the `id` tiebreaker load-bearing. Without it
    // Postgres is free to order the tied rows differently between the page-1 and page-2
    // queries, so one row repeats on one page and disappears from the other.
    //
    // The tied rows carry explicit, ascending ids and are inserted in that same ascending
    // order — so "newest first" demands they come back *reversed*, and a query that merely
    // returns them in physical/insertion order (an `ORDER BY occurred_at` with no tiebreaker,
    // which a small table will happily serve as a stable seq scan) fails rather than passing
    // by luck.
    const tied = new Date(T0 + 5 * DAY);
    const TIED_A = '11111111-1111-4111-8111-111111111111';
    const TIED_B = '22222222-2222-4222-8222-222222222222';
    const TIED_C = '33333333-3333-4333-8333-333333333333';

    const seeded = [
      await createBillingEvent(tenant.id, {
        eventType: 'customer.subscription.created',
        object: subscriptionObject(),
        occurredAt: at(1),
      }),
      await createBillingEvent(tenant.id, { eventType: 'invoice.paid', object: invoiceObject(), occurredAt: at(2) }),
      await createBillingEvent(tenant.id, {
        id: TIED_A,
        eventType: 'invoice.created',
        object: invoiceObject(),
        occurredAt: tied,
      }),
      await createBillingEvent(tenant.id, {
        id: TIED_B,
        eventType: 'invoice.finalized',
        object: invoiceObject(),
        occurredAt: tied,
      }),
      await createBillingEvent(tenant.id, {
        id: TIED_C,
        eventType: 'payment_method.attached',
        object: { id: 'pm_1', object: 'payment_method', card: { brand: 'visa', last4: '4242' } },
        occurredAt: tied,
      }),
      await createBillingEvent(tenant.id, {
        eventType: 'invoice.payment_failed',
        object: invoiceObject({ amountPaid: 0 }),
        occurredAt: at(9),
      }),
    ];
    const seededIds = seeded.map((row) => row.id).sort();

    // Page size 1: every page boundary in the set falls between two rows, including both
    // boundaries inside the three-way tie.
    const walked = await pageThrough(auth, tenant.id, 1);

    expect(walked.items).toHaveLength(6);
    expect(walked.totals.every((total) => total === 6)).toBe(true);
    expect(walked.totalPages.every((pages) => pages === 6)).toBe(true);

    const seenIds = walked.items.map((item) => item.id);
    expect(new Set(seenIds).size).toBe(6); // nothing repeated
    expect([...seenIds].sort()).toEqual(seededIds); // nothing vanished

    // Newest first, and never going back in time across a page boundary.
    const occurred = walked.items.map((item) => Date.parse(item.occurredAt));
    expect(occurred[0]).toBe(at(9).getTime());
    expect(occurred[occurred.length - 1]).toBe(at(1).getTime());
    for (let i = 1; i < occurred.length; i++) {
      expect(occurred[i]).toBeLessThanOrEqual(occurred[i - 1]);
    }

    // The tie is broken by `id`, in the same direction as the sort key — so the three rows
    // written in the same millisecond come back id-descending, the exact reverse of the order
    // they were inserted in. This is the assertion that fails when the ORDER BY is not total.
    expect(seenIds.slice(1, 4)).toEqual([TIED_C, TIED_B, TIED_A]);

    // The same walk at a page size that splits the tie differently must produce the same order —
    // a tiebreaker that is not deterministic would reshuffle here.
    const walkedInPairs = await pageThrough(auth, tenant.id, 2);
    expect(walkedInPairs.items.map((item) => item.id)).toEqual(seenIds);
    const walkedInThrees = await pageThrough(auth, tenant.id, 3);
    expect(walkedInThrees.items.map((item) => item.id)).toEqual(seenIds);
    const wholePage = await getActivity(auth, tenant.id, { limit: 100 });
    expect(wholePage.data.map((item) => item.id)).toEqual(seenIds);

    // Ascending flips the tiebreaker with it, so the tied block reads id-ascending.
    const ascending = await getActivity(auth, tenant.id, { sortOrder: 'asc', limit: 100 });
    expect(ascending.data.map((item) => item.id)).toEqual([...seenIds].reverse());
    expect(ascending.data.map((item) => item.id).slice(2, 5)).toEqual([TIED_A, TIED_B, TIED_C]);
  });

  // ===================== Scenario 9 — completeness =====================

  it('9. Completeness — with no kind filter the item count equals the tenant billing_history row count, and unnarrated event types come back as `other` rather than being dropped', async () => {
    const staff = await createBackofficeUser({ role: 'read_only' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    const seeded = await seedNarrative(tenant.id);

    // Rows the mapper says nothing about, plus rows it cannot even parse: neither may be
    // dropped — the client decides what to hide, the API does not silently lose history.
    const customerUpdated = await createBillingEvent(tenant.id, {
      eventType: 'customer.updated',
      object: { id: CUSTOMER_ID, object: 'customer' },
      occurredAt: at(10),
    });
    const fraudWarning = await createBillingEvent(tenant.id, {
      eventType: 'radar.early_fraud_warning.created',
      object: { id: 'issfr_1', object: 'radar.early_fraud_warning' },
      occurredAt: at(11),
    });
    const nonJson = await createBillingEvent(tenant.id, {
      eventType: 'invoice.paid',
      payload: 'not json at all',
      occurredAt: at(12),
    });
    const nullPayload = await createBillingEvent(tenant.id, {
      eventType: 'customer.subscription.updated',
      payload: null,
      occurredAt: at(13),
    });
    const truncated = await createBillingEvent(tenant.id, {
      eventType: 'invoice.finalized',
      payload: '{"id":"evt_trunc","object":"event","data":{"obj',
      occurredAt: at(14),
    });

    const rowsInTable = await ctx.db
      .select({ id: billingHistory.id })
      .from(billingHistory)
      .where(eq(billingHistory.tenantId, tenant.id));
    expect(rowsInTable).toHaveLength(14);

    const result = await getActivity(auth, tenant.id, { limit: 100 });

    // One-for-one with `billing_history` (STORY-031 AC), by count and by id set.
    expect(result.meta.total).toBe(rowsInTable.length);
    expect(result.data).toHaveLength(rowsInTable.length);
    expect(result.data.map((item) => item.id).sort()).toEqual(rowsInTable.map((row) => row.id).sort());

    const byId = new Map(result.data.map((item) => [item.id, item]));

    // Types the mapper does not narrate come back as `other`, titled with the raw Stripe type.
    expect(byId.get(seeded.unnarrated.id)).toMatchObject({
      kind: 'other',
      title: 'charge.refunded',
      eventType: 'charge.refunded',
    });
    expect(byId.get(customerUpdated.id)).toMatchObject({ kind: 'other', title: 'customer.updated' });
    expect(byId.get(fraudWarning.id)).toMatchObject({ kind: 'other', title: 'radar.early_fraud_warning.created' });

    // Malformed payloads degrade, they do not disappear and they do not 500. A truncated
    // `invoice.paid` in particular must not claim `kind: 'invoice.paid'` with no amount, which
    // would render as a $0 payment.
    expect(byId.get(nonJson.id)).toMatchObject({
      kind: 'other',
      title: 'invoice.paid',
      eventType: 'invoice.paid',
      amountCents: null,
      currency: null,
      invoiceUrl: null,
    });
    expect(byId.get(nullPayload.id)).toMatchObject({
      kind: 'other',
      title: 'customer.subscription.updated',
      from: null,
      to: null,
    });
    expect(byId.get(truncated.id)).toMatchObject({ kind: 'other', title: 'invoice.finalized', amountCents: null });

    // The raw payload text is never echoed into the response.
    const rendered = JSON.stringify(result.data);
    expect(rendered).not.toContain('not json at all');
    expect(rendered).not.toContain('previous_attributes');
    expect(rendered).not.toContain('[object Object]');
  });

  it('9b. The narrative reads as a story — every derived kind survives serialization with both sides intact', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    const seeded = await seedNarrative(tenant.id);

    const result = await getActivity(auth, tenant.id, { limit: 100, sortOrder: 'asc' });
    const byId = new Map(result.data.map((item) => [item.id, item]));

    expect(byId.get(seeded.started.id)).toMatchObject({ kind: 'subscription.started', title: 'Subscription started' });
    expect(byId.get(seeded.paid.id)).toMatchObject({
      kind: 'invoice.paid',
      amountCents: 1000,
      currency: 'USD',
      invoiceUrl: 'https://invoice.stripe.com/i/acct_1SQe0Int031/test_YWNjdF8xU1FlMEludDAzMQ',
    });
    expect(byId.get(seeded.failed.id)).toMatchObject({
      kind: 'invoice.payment_failed',
      amountCents: 2500,
      currency: 'EUR',
    });
    expect(byId.get(seeded.wentPastDue.id)).toMatchObject({ kind: 'status.changed', from: 'active', to: 'past_due' });
    expect(byId.get(seeded.renewed.id)).toMatchObject({ kind: 'renewed' });
    expect(byId.get(seeded.cancelScheduled.id)).toMatchObject({ kind: 'cancel_scheduled' });

    // The upgrade carries both sides, resolved against `plans` through the price ids.
    expect(byId.get(seeded.upgrade.id)).toMatchObject({
      kind: 'plan.changed',
      from: { planCode: 'pro', planName: 'Pro', interval: 'month', stripePriceId: PRICE_PRO_MONTHLY },
      to: { planCode: 'business', planName: 'Business', interval: 'month', stripePriceId: PRICE_BUSINESS_MONTHLY },
    });

    // The documented item shape, enumerated positively — no field can be dropped silently.
    const upgradeItem = byId.get(seeded.upgrade.id);
    expect(upgradeItem).toBeDefined();
    if (upgradeItem) {
      expect(Object.keys(upgradeItem).sort()).toEqual(
        [
          'id',
          'occurredAt',
          'kind',
          'title',
          'detail',
          'from',
          'to',
          'amountCents',
          'currency',
          'eventType',
          'stripeEventId',
          'invoiceUrl',
        ].sort(),
      );
    }
  });

  it('9c. A price id belonging to a soft-deleted plan still resolves to that plan name — history does not decay into bare price ids', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    await seedPlanCatalog();

    const historic = await createBillingEvent(tenant.id, {
      eventType: 'customer.subscription.updated',
      object: subscriptionObject({ priceId: PRICE_PRO_MONTHLY }),
      previousAttributes: { items: { object: 'list', data: [subscriptionItem(PRICE_RETIRED_STARTER)] } },
      occurredAt: at(1),
    });
    const unknownPrice = await createBillingEvent(tenant.id, {
      eventType: 'customer.subscription.updated',
      object: subscriptionObject({ priceId: 'price_int031_never_seeded' }),
      previousAttributes: { items: { object: 'list', data: [subscriptionItem(PRICE_PRO_MONTHLY)] } },
      occurredAt: at(2),
    });

    const result = await getActivity(auth, tenant.id, { limit: 100 });
    const byId = new Map(result.data.map((item) => [item.id, item]));

    expect(byId.get(historic.id)).toMatchObject({
      kind: 'plan.changed',
      from: { planCode: 'starter-retired', planName: 'Starter (retired)', interval: 'month' },
      to: { planCode: 'pro' },
    });
    // An id no `plans` row claims falls back to the raw price id with planCode: null.
    expect(byId.get(unknownPrice.id)).toMatchObject({
      kind: 'plan.changed',
      to: { planCode: null, planName: null, interval: null, stripePriceId: 'price_int031_never_seeded' },
    });
  });

  // ===================== Scenario 10 — filters =====================

  it('10. Filters — kind=invoice.payment_failed returns only those; a date range narrows correctly; a repeated kind takes both values', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    const seeded = await seedNarrative(tenant.id);

    const failedOnly = await getActivity(auth, tenant.id, { kind: 'invoice.payment_failed', limit: 100 });
    expect(failedOnly.meta.total).toBe(1);
    expect(failedOnly.data.map((item) => item.id)).toEqual([seeded.failed.id]);
    expect(failedOnly.data.every((item) => item.kind === 'invoice.payment_failed')).toBe(true);

    // Repeatable: `?kind=a&kind=b` is a union, not a last-one-wins.
    const twoKinds = await getActivity(auth, tenant.id, {
      kind: ['invoice.paid', 'invoice.payment_failed'],
      limit: 100,
    });
    expect(twoKinds.meta.total).toBe(2);
    expect(twoKinds.data.map((item) => item.id).sort()).toEqual([seeded.paid.id, seeded.failed.id].sort());

    // A single-value `?kind=` arrives as a scalar and must behave identically.
    const scalarKind = await getActivity(auth, tenant.id, { kind: 'renewed', limit: 100 });
    expect(scalarKind.meta.total).toBe(1);
    expect(scalarKind.data.map((item) => item.id)).toEqual([seeded.renewed.id]);

    // `other` is the open complement: the unnarrated charge.refunded row, and nothing that has
    // a real narrative.
    const other = await getActivity(auth, tenant.id, { kind: 'other', limit: 100 });
    expect(other.meta.total).toBe(1);
    expect(other.data.map((item) => item.id)).toEqual([seeded.unnarrated.id]);

    // Date range: at(4)..at(6) inclusive covers invoice.payment_failed, past_due and renewed.
    const ranged = await getActivity(auth, tenant.id, {
      from: at(4).toISOString(),
      to: at(6).toISOString(),
      limit: 100,
    });
    expect(ranged.meta.total).toBe(3);
    expect(ranged.data.map((item) => item.id).sort()).toEqual(
      [seeded.failed.id, seeded.wentPastDue.id, seeded.renewed.id].sort(),
    );

    // Both bounds are inclusive.
    const singleDay = await getActivity(auth, tenant.id, {
      from: at(7).toISOString(),
      to: at(7).toISOString(),
      limit: 100,
    });
    expect(singleDay.meta.total).toBe(1);
    expect(singleDay.data.map((item) => item.id)).toEqual([seeded.unnarrated.id]);

    // Filters compose: the date range narrows the kind-filtered population too.
    const kindAndRange = await getActivity(auth, tenant.id, {
      kind: 'plan.changed',
      from: at(7).toISOString(),
      limit: 100,
    });
    expect(kindAndRange.meta.total).toBe(1);
    expect(kindAndRange.data.map((item) => item.id)).toEqual([seeded.downgrade.id]);

    // A kind outside the closed set is a 400, not a silently empty page.
    const badKind = await request(ctx.server)
      .get(activityRoute(tenant.id))
      .query({ kind: 'plan.upgraded' })
      .set('Authorization', auth);
    expect(badKind.status).toBe(400);

    const badDate = await request(ctx.server)
      .get(activityRoute(tenant.id))
      .query({ from: 'last-tuesday' })
      .set('Authorization', auth);
    expect(badDate.status).toBe(400);

    const overLimit = await request(ctx.server)
      .get(activityRoute(tenant.id))
      .query({ limit: 1000 })
      .set('Authorization', auth);
    expect(overLimit.status).toBe(400);
  });

  it("10c. Date validation — ISO 8601 forms new Date() can't parse (ordinal, week, basic) are 400, never a 500; a valid full ISO datetime still works", async () => {
    // Each of `from`/`to` below is a valid ISO 8601 date string — `@IsDateString()` (validator.js's
    // `isISO8601`) accepts all three forms — but `new Date(...)` returns `Invalid Date` for every
    // one of them. Before the fix that invalid `Date` reached Drizzle, whose `mapToDriverValue`
    // calls `.toISOString()` and throws `RangeError: Invalid time value`, so the request 500'd with
    // the failed SQL in the response body instead of the 400 a malformed date deserves.
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    await createBillingEvent(tenant.id, { eventType: 'invoice.paid', object: invoiceObject(), occurredAt: at(1) });

    const unparsable = [
      { from: '2026-366' }, // ordinal date
      { from: '2026-W53' }, // week date
      { from: '20260231' }, // basic (no separators) form, and not even a real calendar day
      { to: '2026-366' },
    ];
    for (const query of unparsable) {
      const res = await request(ctx.server).get(activityRoute(tenant.id)).query(query).set('Authorization', auth);
      expect(res.status).toBe(400);
    }

    // A full, valid ISO 8601 datetime is unaffected by the narrower validator.
    const ok = await getActivity(auth, tenant.id, { from: '2026-05-01T00:00:00Z' });
    expect(ok.meta.total).toBe(1);
  });

  it('10d. Inclusive `to` — a date-only bound covers the whole day, alone and paired with a same-day `from`', async () => {
    // A date-only value parses to midnight UTC. Before the fix an inclusive `?to=2026-05-01`
    // therefore excluded every event on 2026-05-01 after 00:00:00 — the documented "inclusive"
    // contract silently lying for the one shape (a bare date) callers are most likely to send.
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);

    const DAY_ONLY = '2026-05-01';
    const midnight = await createBillingEvent(tenant.id, {
      eventType: 'invoice.paid',
      object: invoiceObject(),
      occurredAt: new Date(`${DAY_ONLY}T00:00:00.000Z`),
    });
    const midday = await createBillingEvent(tenant.id, {
      eventType: 'invoice.paid',
      object: invoiceObject(),
      occurredAt: new Date(`${DAY_ONLY}T12:00:00.000Z`),
    });
    const lastSecond = await createBillingEvent(tenant.id, {
      eventType: 'invoice.paid',
      object: invoiceObject(),
      occurredAt: new Date(`${DAY_ONLY}T23:59:59.000Z`),
    });
    // One millisecond into the next day — proves the inclusive bound stops at end-of-day rather
    // than reading forever.
    const nextDay = await createBillingEvent(tenant.id, {
      eventType: 'invoice.paid',
      object: invoiceObject(),
      occurredAt: new Date('2026-05-02T00:00:00.001Z'),
    });

    const withinTheDay = [midnight.id, midday.id, lastSecond.id].sort();

    const toOnly = await getActivity(auth, tenant.id, { to: DAY_ONLY, limit: 100 });
    expect(toOnly.data.map((item) => item.id).sort()).toEqual(withinTheDay);
    expect(toOnly.data.map((item) => item.id)).not.toContain(nextDay.id);

    const fromAndTo = await getActivity(auth, tenant.id, { from: DAY_ONLY, to: DAY_ONLY, limit: 100 });
    expect(fromAndTo.data.map((item) => item.id).sort()).toEqual(withinTheDay);
  });

  // ===================== The one that matters — filtered pagination totals =====================

  it('10b. Filtered pagination totals — ?kind=plan.changed&limit=1 reports meta.total 2 (not 5, not the table count), pages through exactly those 2 distinct items, and meta.totalPages agrees', async () => {
    // This is the assertion that catches a SQL-paginated implementation: `kind` is derived from
    // the payload in JS, so a `LIMIT/OFFSET` + `count(*)` over the rows SQL *can* narrow
    // (`event_type = 'customer.subscription.updated'`, five rows here) would report
    // `meta.total: 5` and hand back pages that shrink or empty out as the reader walks them —
    // a total that flatly disagrees with `data`.
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    const seeded = await seedNarrative(tenant.id);

    // The fixture's shape, restated as an assertion so the numbers below cannot drift:
    // 9 rows in total, 5 of them `customer.subscription.updated`, only 2 genuinely plan changes.
    const allRows = await ctx.db
      .select({ id: billingHistory.id })
      .from(billingHistory)
      .where(eq(billingHistory.tenantId, tenant.id));
    expect(allRows).toHaveLength(9);
    const updatedRows = await ctx.db
      .select({ id: billingHistory.id })
      .from(billingHistory)
      .where(
        and(eq(billingHistory.tenantId, tenant.id), eq(billingHistory.eventType, 'customer.subscription.updated')),
      );
    expect(updatedRows).toHaveLength(5);

    const firstPage = await getActivity(auth, tenant.id, { kind: 'plan.changed', limit: 1, page: 1 });
    expect(firstPage.meta).toEqual({
      page: 1,
      limit: 1,
      total: 2, // NOT 5 (the event_type count) and NOT 9 (the table count)
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
      // This tiny fixture never approaches LIST_SAFETY_CEILING — the flag's presence on a
      // routine, well-formed filtered read is pinned here (see scenario 20 for the true case).
      truncated: false,
    });
    expect(firstPage.data).toHaveLength(1);

    const secondPage = await getActivity(auth, tenant.id, { kind: 'plan.changed', limit: 1, page: 2 });
    expect(secondPage.meta).toEqual({
      page: 2,
      limit: 1,
      total: 2,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
      truncated: false,
    });
    expect(secondPage.data).toHaveLength(1);

    // Paging yields exactly the two plan changes, newest first, each exactly once.
    const walked = await pageThrough(auth, tenant.id, 1, { kind: 'plan.changed' });
    expect(walked.items.map((item) => item.id)).toEqual([seeded.downgrade.id, seeded.upgrade.id]);
    expect(new Set(walked.items.map((item) => item.id)).size).toBe(2);
    expect(walked.totals).toEqual([2, 2]);
    expect(walked.totalPages).toEqual([2, 2]);
    expect(walked.items.every((item) => item.kind === 'plan.changed')).toBe(true);

    // A page past the end of the filtered set is empty but still reports the true total.
    const beyond = await getActivity(auth, tenant.id, { kind: 'plan.changed', limit: 1, page: 3 });
    expect(beyond.data).toEqual([]);
    expect(beyond.meta).toMatchObject({ total: 2, totalPages: 2, hasNextPage: false });

    // The same must hold for a kind that shares its Stripe type with four others.
    const renewedPage = await getActivity(auth, tenant.id, { kind: 'renewed', limit: 1 });
    expect(renewedPage.meta).toMatchObject({ total: 1, totalPages: 1 });
    expect(renewedPage.data.map((item) => item.id)).toEqual([seeded.renewed.id]);

    // And for a multi-kind filter that spans two Stripe types.
    const spanning = await pageThrough(auth, tenant.id, 1, { kind: ['plan.changed', 'invoice.payment_failed'] });
    expect(spanning.totals).toEqual([3, 3, 3]);
    expect(spanning.totalPages).toEqual([3, 3, 3]);
    expect(spanning.items.map((item) => item.id)).toEqual([seeded.downgrade.id, seeded.failed.id, seeded.upgrade.id]);

    // Unfiltered, the same walk is one-for-one with the table — the two paths must agree.
    const unfiltered = await pageThrough(auth, tenant.id, 2);
    expect(unfiltered.totals.every((total) => total === 9)).toBe(true);
    expect(new Set(unfiltered.items.map((item) => item.id)).size).toBe(9);
  });

  // ===================== Scenario 20 — truncation is observable =====================

  it('20. A kind filter that hits the row-scan ceiling reports meta.truncated true with a lower-bound total; the unfiltered read of the same tenant reports the real count(*) and truncated false', async () => {
    // `kind` is derived in JS, so a filtered read that cannot be narrowed away scans up to
    // `LIST_SAFETY_CEILING + 1` rows to detect whether it ran off the end of that window. Every
    // row here is `customer.subscription.updated` mapping to `status.changed`, so the filter
    // cannot narrow further on `event_type` either — the whole (huge) population is candidate.
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);

    // LIST_SAFETY_CEILING + 5: enough that the ceiling is genuinely exceeded (an exactly-
    // LIST_SAFETY_CEILING history is NOT truncated — that off-by-one is defect #2's second half),
    // and small enough that one bulk insert stays fast.
    const TOTAL_ROWS = LIST_SAFETY_CEILING + 5;
    const baseTime = T0 - 400 * DAY;

    const rows = Array.from({ length: TOTAL_ROWS }, (_, i) => {
      const wellFormed = {
        id: `evt_ceiling_${i}`,
        object: 'event',
        api_version: '2026-06-24.dahlia',
        created: Math.floor((baseTime + i * 1000) / 1000),
        livemode: false,
        type: 'customer.subscription.updated',
        data: { object: subscriptionObject({ status: 'past_due' }), previous_attributes: { status: 'active' } },
      };
      return {
        tenantId: tenant.id,
        eventType: 'customer.subscription.updated',
        stripeEventId: `evt-ceiling-${randomUUID()}`,
        payload: JSON.stringify(wellFormed) as unknown as Record<string, unknown>,
        occurredAt: new Date(baseTime + i * 1000),
      };
    });

    // A single bulk insert — looping thousands of single-row inserts would be far too slow here.
    await ctx.db.insert(billingHistory).values(rows);

    const rowCount = await ctx.db
      .select({ id: billingHistory.id })
      .from(billingHistory)
      .where(eq(billingHistory.tenantId, tenant.id));
    expect(rowCount).toHaveLength(TOTAL_ROWS);

    // The filtered path only ever sees the newest LIST_SAFETY_CEILING + 1 rows of the candidate
    // event_type — the other 4 rows are older history the filter never scanned, so `total` is a
    // lower bound, not the true count.
    const filtered = await getActivity(auth, tenant.id, { kind: 'status.changed', limit: 1 });
    expect(filtered.meta.truncated).toBe(true);
    expect(filtered.meta.total).toBe(LIST_SAFETY_CEILING);
    expect(filtered.meta.total).toBeLessThan(TOTAL_ROWS);

    // The unfiltered read paginates in SQL with a real `count(*)`: every row is counted,
    // truncation cannot happen on this path, and the flag says so honestly.
    const unfiltered = await getActivity(auth, tenant.id, { limit: 1 });
    expect(unfiltered.meta.truncated).toBe(false);
    expect(unfiltered.meta.total).toBe(TOTAL_ROWS);
  });

  // ===================== Scenario 11 — authority, 404s, audit =====================

  it('11. Authority — a customer JWT is 401 and a deactivated staff token is 403, on a tenant that does exist', async () => {
    const { tenant, auth: customer } = await createTenantWithUser(ctx.db, { role: 'owner' });
    await createBillingEvent(tenant.id, { eventType: 'invoice.paid', object: invoiceObject(), occurredAt: at(1) });

    // The workspace's own owner, holding a perfectly valid customer token.
    const customerRes = await request(ctx.server).get(activityRoute(tenant.id)).set('Authorization', bearer(customer));
    expect(customerRes.status).toBe(401);
    expect(errorBody(customerRes).message).toBe('Back-office authentication required');

    // Not even an unauthenticated probe leaks whether the organization exists.
    expect((await request(ctx.server).get(activityRoute(tenant.id))).status).toBe(401);

    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    expect((await request(ctx.server).get(activityRoute(tenant.id)).set('Authorization', auth)).status).toBe(200);

    // Deactivated mid-session: the token is still cryptographically valid.
    await ctx.db.update(backofficeUsers).set({ isActive: false }).where(eq(backofficeUsers.id, staff.id));
    const deactivatedRes = await request(ctx.server).get(activityRoute(tenant.id)).set('Authorization', auth);
    expect(deactivatedRes.status).toBe(403);
    expect(errorBody(deactivatedRes).message).toBe('Back-office access required');
  });

  it('11b. 404s — unknown tenant → 404; soft-deleted tenant → 404 and ?includeDeleted=true → 200; a non-uuid param → 400', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const missingRes = await request(ctx.server).get(activityRoute(randomUUID())).set('Authorization', auth);
    expect(missingRes.status).toBe(404);
    expect(errorBody(missingRes).message).toBe('Organization not found');

    const deletedAt = new Date('2026-04-01T12:00:00.000Z');
    const deleted = await createTenant(ctx.db, { deletedAt });
    await seedPlanCatalog();
    const row = await createBillingEvent(deleted.id, {
      eventType: 'invoice.paid',
      object: invoiceObject(),
      occurredAt: at(1),
    });

    // An organization with history behind it still 404s without the explicit escape hatch — an
    // empty timeline would read as "this organization never did anything".
    expect((await request(ctx.server).get(activityRoute(deleted.id)).set('Authorization', auth)).status).toBe(404);

    const withDeleted = await getActivity(auth, deleted.id, { includeDeleted: 'true' });
    expect(withDeleted.meta.total).toBe(1);
    expect(withDeleted.data.map((item) => item.id)).toEqual([row.id]);
    // Same terms as STORY-030's detail page and invoices tab, so the three tabs of one page
    // cannot disagree about whether this organization exists.
    expect(
      (
        await request(ctx.server)
          .get(`/back-office/billing/organizations/${deleted.id}`)
          .query({ includeDeleted: 'true' })
          .set('Authorization', auth)
      ).status,
    ).toBe(200);

    const badParam = await request(ctx.server).get(activityRoute('not-a-uuid')).set('Authorization', auth);
    expect(badParam.status).toBe(400);

    // `includeDeleted` on a tenant that simply does not exist is still a 404 — the escape hatch
    // widens visibility, it does not invent an organization.
    const stillMissing = await request(ctx.server)
      .get(activityRoute(randomUUID()))
      .query({ includeDeleted: 'true' })
      .set('Authorization', auth);
    expect(stillMissing.status).toBe(404);
  });

  it('11c. Audit — exactly one backoffice_audit_logs row per successful read, carrying the viewed tenant_id; a 404 writes none', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    await seedNarrative(tenant.id);

    expect((await request(ctx.server).get(activityRoute(tenant.id)).set('Authorization', auth)).status).toBe(200);

    const rows = await ctx.db.select().from(backofficeAuditLogs);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorBackofficeUserId: staff.id,
      // Unlike the cross-tenant list reads, this row names the viewed organization.
      tenantId: tenant.id,
      action: 'billing.organization.activity.list',
      entityType: 'tenant',
      entityId: tenant.id,
      route: `GET ${activityRoute(tenant.id)}`,
    });

    // One row per read, not one per page of results.
    await getActivity(auth, tenant.id, { kind: 'plan.changed', limit: 1, page: 2 });
    const afterSecond = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(eq(backofficeAuditLogs.action, 'billing.organization.activity.list'));
    expect(afterSecond).toHaveLength(2);

    // A 404 must not leave a row claiming this organization's activity was viewed.
    await ctx.db.delete(backofficeAuditLogs);
    expect((await request(ctx.server).get(activityRoute(randomUUID())).set('Authorization', auth)).status).toBe(404);
    expect((await request(ctx.server).get(activityRoute('not-a-uuid')).set('Authorization', auth)).status).toBe(400);
    expect(await ctx.db.select().from(backofficeAuditLogs)).toHaveLength(0);

    // Neither must a 401.
    const { tenant: other, auth: customer } = await createTenantWithUser(ctx.db, { role: 'owner' });
    expect((await request(ctx.server).get(activityRoute(other.id)).set('Authorization', bearer(customer))).status).toBe(
      401,
    );
    expect(await ctx.db.select().from(backofficeAuditLogs)).toHaveLength(0);
  });

  // ===================== Cross-tenant isolation =====================

  it("12. Cross-tenant isolation — another organization's billing_history rows never appear, in any filter or page", async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const tenant = await createTenant(ctx.db);
    const neighbour = await createTenant(ctx.db);
    const seeded = await seedNarrative(tenant.id);

    // The neighbour gets a row of every shape this suite asserts on, at overlapping timestamps.
    const neighbourRows = [
      await createBillingEvent(neighbour.id, {
        eventType: 'customer.subscription.updated',
        object: subscriptionObject({ priceId: PRICE_BUSINESS_MONTHLY }),
        previousAttributes: { items: { object: 'list', data: [subscriptionItem(PRICE_PRO_MONTHLY)] } },
        occurredAt: at(3),
      }),
      await createBillingEvent(neighbour.id, {
        eventType: 'invoice.payment_failed',
        object: invoiceObject({ amountPaid: 0 }),
        occurredAt: at(4),
      }),
      await createBillingEvent(neighbour.id, {
        eventType: 'charge.refunded',
        object: { id: 'ch_2', object: 'charge' },
        occurredAt: at(7),
      }),
    ];
    const neighbourIds = new Set(neighbourRows.map((row) => row.id));

    const queries: Record<string, string | string[] | number>[] = [
      { limit: 100 },
      { kind: 'plan.changed', limit: 100 },
      { kind: ['invoice.payment_failed', 'other'], limit: 100 },
      { from: at(1).toISOString(), to: at(20).toISOString(), limit: 100 },
      { sortOrder: 'asc', limit: 100 },
    ];

    for (const query of queries) {
      const result = await getActivity(auth, tenant.id, query);
      for (const item of result.data) {
        expect(neighbourIds.has(item.id)).toBe(false);
      }
    }

    // Totals are per-organization too, not table-wide.
    const mine = await getActivity(auth, tenant.id, { limit: 100 });
    expect(mine.meta.total).toBe(9);
    const theirs = await getActivity(auth, neighbour.id, { limit: 100 });
    expect(theirs.meta.total).toBe(3);
    expect(theirs.data.map((item) => item.id).sort()).toEqual([...neighbourIds].sort());

    // And the neighbour's identically-shaped upgrade is a separate row from ours.
    expect(theirs.data.map((item) => item.id)).not.toContain(seeded.upgrade.id);
  });

  // ===================== Sorting =====================

  it('13. sortOrder=asc flips the order (filtered and unfiltered); sortBy is accepted and ignored', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    const seeded = await seedNarrative(tenant.id);

    const desc = await getActivity(auth, tenant.id, { limit: 100 });
    const asc = await getActivity(auth, tenant.id, { sortOrder: 'asc', limit: 100 });

    expect(asc.data.map((item) => item.id)).toEqual([...desc.data].reverse().map((item) => item.id));
    expect(asc.data[0].id).toBe(seeded.started.id);
    expect(desc.data[0].id).toBe(seeded.cancelScheduled.id);

    // The direction must survive the in-memory pagination of the filtered path too.
    const filteredAsc = await pageThrough(auth, tenant.id, 1, { kind: 'plan.changed', sortOrder: 'asc' });
    expect(filteredAsc.items.map((item) => item.id)).toEqual([seeded.upgrade.id, seeded.downgrade.id]);
    expect(filteredAsc.totals).toEqual([2, 2]);

    // `sortBy` is inherited from PaginationDto and deliberately unused: a caller sending it gets
    // a 200 whose ordering is unchanged, exactly like STORY-030's invoices route.
    const withSortBy = await getActivity(auth, tenant.id, { sortBy: 'amountCents', limit: 100 });
    expect(withSortBy.data.map((item) => item.id)).toEqual(desc.data.map((item) => item.id));

    const explicitDesc = await getActivity(auth, tenant.id, { sortOrder: 'desc', limit: 100 });
    expect(explicitDesc.data.map((item) => item.id)).toEqual(desc.data.map((item) => item.id));
  });

  // ===================== Well-formed empties =====================

  it('14. An organization with no billing history at all is a well-formed empty page, not a 404', async () => {
    const staff = await createBackofficeUser({ role: 'read_only' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);

    const result = await getActivity(auth, tenant.id);
    expect(result.data).toEqual([]);
    expect(result.meta).toEqual({
      page: 1,
      limit: 10,
      total: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
      truncated: false,
    });

    // Including under a `kind` filter, where the total comes from a different code path.
    const filtered = await getActivity(auth, tenant.id, { kind: 'plan.changed' });
    expect(filtered.data).toEqual([]);
    expect(filtered.meta).toMatchObject({ total: 0, totalPages: 0, truncated: false });
  });

  it('15. Soft-deleted billing_history rows are excluded from both the page and its total', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    await seedPlanCatalog();

    const kept = await createBillingEvent(tenant.id, {
      eventType: 'invoice.paid',
      object: invoiceObject(),
      occurredAt: at(1),
    });
    const removed = await createBillingEvent(tenant.id, {
      eventType: 'invoice.paid',
      object: invoiceObject(),
      occurredAt: at(2),
    });
    const removedChange = await createBillingEvent(tenant.id, {
      eventType: 'customer.subscription.updated',
      object: subscriptionObject({ priceId: PRICE_BUSINESS_MONTHLY }),
      previousAttributes: { items: { object: 'list', data: [subscriptionItem(PRICE_PRO_MONTHLY)] } },
      occurredAt: at(3),
    });
    await ctx.db
      .update(billingHistory)
      .set({ deletedAt: new Date('2026-06-01T00:00:00.000Z') })
      .where(eq(billingHistory.id, removed.id));
    await ctx.db
      .update(billingHistory)
      .set({ deletedAt: new Date('2026-06-01T00:00:00.000Z') })
      .where(eq(billingHistory.id, removedChange.id));

    const result = await getActivity(auth, tenant.id, { limit: 100 });
    expect(result.meta.total).toBe(1);
    expect(result.data.map((item) => item.id)).toEqual([kept.id]);

    // The filtered path shares the same WHERE clause, so it must agree.
    const filtered = await getActivity(auth, tenant.id, { kind: 'plan.changed', limit: 100 });
    expect(filtered.meta.total).toBe(0);
    expect(filtered.data).toEqual([]);
  });

  it('16. A page past the end of an unfiltered set is empty but still reports the true total', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    await seedNarrative(tenant.id);

    const beyond = await getActivity(auth, tenant.id, { page: 1_000_000, limit: 10 });
    expect(beyond.data).toEqual([]);
    expect(beyond.meta).toMatchObject({ page: 1_000_000, limit: 10, total: 9 });

    // `1e21` passes `Number.isInteger` and would reach Postgres in exponent notation without
    // PaginationDto's ceiling — a 500 where a 400 belongs.
    const exponent = await request(ctx.server)
      .get(activityRoute(tenant.id))
      .query({ page: '1e21' })
      .set('Authorization', auth);
    expect(exponent.status).toBe(400);

    const overMax = await request(ctx.server)
      .get(activityRoute(tenant.id))
      .query({ page: 1_000_001 })
      .set('Authorization', auth);
    expect(overMax.status).toBe(400);
  });

  it('17. Every back-office role holds organizations.read, so none of them is refused this route', async () => {
    const tenant = await createTenant(ctx.db);
    await seedPlanCatalog();
    await createBillingEvent(tenant.id, { eventType: 'invoice.paid', object: invoiceObject(), occurredAt: at(1) });

    const roles: BackofficeRole[] = ['super_admin', 'support', 'finance', 'engineer', 'read_only'];
    // Cross-checked against the static permission map, so a role added there — or one that
    // loses `organizations.read` — fails here rather than shipping a silently 403ing tab.
    expect(roles).toHaveLength(Object.keys(BACKOFFICE_ROLE_PERMISSIONS).length);
    for (const role of roles) {
      expect(BACKOFFICE_ROLE_PERMISSIONS[role]).toContain('organizations.read');
    }

    for (const role of roles) {
      const staff = await createBackofficeUser({ role });
      const res = await request(ctx.server)
        .get(activityRoute(tenant.id))
        .set('Authorization', backofficeBearer(staff.id));
      expect(res.status).toBe(200);
      expect(body<ActivityListBody>(res).data.meta.total).toBe(1);
    }
  });

  it('18. No content leakage — a project or task name never reaches the activity feed', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const { tenant, user } = await createTenantWithUser(ctx.db);
    await seedNarrative(tenant.id);

    // Actually create the content this test claims to check for — the previous version created
    // neither and merely proved the billing feed says nothing about work items that were never
    // there to leak. Sentinel names are unique per run so a false negative from cross-test reuse
    // is not possible.
    const PROJECT_NAME_SENTINEL = `Sentinel Project ${randomUUID()}`;
    const TASK_NAME_SENTINEL = `Sentinel Task ${randomUUID()}`;
    const project = await createProject(
      ctx.db,
      { tenantId: tenant.id, createdBy: user.id },
      { name: PROJECT_NAME_SENTINEL },
    );
    await createTask(
      ctx.db,
      { tenantId: tenant.id, createdBy: user.id, projectId: project.id },
      { name: TASK_NAME_SENTINEL },
    );

    const res = await request(ctx.server)
      .get(activityRoute(tenant.id))
      .query({ limit: 100 })
      .set('Authorization', auth);
    expect(res.status).toBe(200);

    const raw = JSON.stringify(res.body);
    // The timeline reports what Stripe said about billing, never the customer's own content —
    // and never the raw event envelope either (customer ids, metadata, webhook internals).
    expect(raw).not.toContain(PROJECT_NAME_SENTINEL);
    expect(raw).not.toContain(TASK_NAME_SENTINEL);
    expect(raw).not.toContain(CUSTOMER_ID);
    expect(raw).not.toContain('previous_attributes');
    expect(raw).not.toContain('"livemode"');
  });

  // ===================== Kind coverage across the closed set =====================

  it('19. Every kind the mapper can emit is filterable and returns exactly its own items', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const tenant = await createTenant(ctx.db);
    const seeded = await seedNarrative(tenant.id);

    const canceled = await createBillingEvent(tenant.id, {
      eventType: 'customer.subscription.deleted',
      object: subscriptionObject({ priceId: PRICE_PRO_MONTHLY }),
      occurredAt: at(12),
    });
    const cardChanged = await createBillingEvent(tenant.id, {
      eventType: 'payment_method.attached',
      object: { id: 'pm_1SQe0Int031', object: 'payment_method', card: { brand: 'visa', last4: '4242' } },
      occurredAt: at(13),
    });
    const cancelReverted = await createBillingEvent(tenant.id, {
      eventType: 'customer.subscription.updated',
      object: subscriptionObject({ cancelAtPeriodEnd: false }),
      previousAttributes: { cancel_at_period_end: true },
      occurredAt: at(14),
    });

    const expected: Array<[ActivityKind, string[]]> = [
      ['subscription.started', [seeded.started.id]],
      ['plan.changed', [seeded.downgrade.id, seeded.upgrade.id]],
      ['status.changed', [seeded.wentPastDue.id]],
      ['renewed', [seeded.renewed.id]],
      ['cancel_scheduled', [seeded.cancelScheduled.id]],
      ['cancel_reverted', [cancelReverted.id]],
      ['subscription.canceled', [canceled.id]],
      ['invoice.paid', [seeded.paid.id]],
      ['invoice.payment_failed', [seeded.failed.id]],
      ['card.changed', [cardChanged.id]],
      ['other', [seeded.unnarrated.id]],
    ];

    let filteredTotal = 0;
    for (const [kind, ids] of expected) {
      const result = await getActivity(auth, tenant.id, { kind, limit: 100 });
      expect(result.meta.total).toBe(ids.length);
      expect(result.data.map((item) => item.id).sort()).toEqual([...ids].sort());
      expect(result.data.every((item) => item.kind === kind)).toBe(true);
      filteredTotal += ids.length;
    }

    // The eleven kinds partition the feed: every row lands in exactly one of them, so the
    // filtered totals must sum to the unfiltered total.
    const unfiltered = await getActivity(auth, tenant.id, { limit: 100 });
    expect(filteredTotal).toBe(unfiltered.meta.total);
    expect(unfiltered.meta.total).toBe(12);
  });
});
