import './setup/env';

import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { and, eq, sql } from 'drizzle-orm';
import { sign } from 'jsonwebtoken';
import request from 'supertest';

import {
  backofficeAuditLogs,
  backofficeUsers,
  subscriptions,
  tenants,
  users,
  workspaceMembers,
} from '../../src/schema';
import type { PaginatedResponse } from '../../src/common/dto/pagination.dto';
import type {
  OrganizationBillingDetail,
  OrganizationInvoiceRow,
} from '../../src/modules/back-office/billing/organization-billing.service';
import type { SubscriptionOverviewRow } from '../../src/modules/back-office/billing/subscription-overview.service';
import { FREE_LIMITS } from '../../src/modules/billing/plan-limits.constants';
import { STRIPE_CLIENT } from '../../src/modules/billing/stripe.constants';
import { StripeService } from '../../src/modules/billing/stripe.service';
import { PLAN_SEEDS } from '../../scripts/seed-plans';
import {
  createInvoice,
  createProject,
  createTask,
  createTenant,
  createTenantWithUser,
  createUser,
  subscribeTenant,
} from './setup/factories';
import { bearer, body, createTestApp, errorBody, truncateAll, type TestContext } from './setup/test-app';

/** Local `overrides` typing mirror of `setup/factories.ts`'s `Insert<T>` — not exported there. */
type Insert<T extends { $inferInsert: unknown }> = T['$inferInsert'];

type WorkspaceRole = (typeof workspaceMembers.role.enumValues)[number];

/**
 * The service returns `Date`s; JSON turns every one of them into an ISO string on the way
 * out. Mapping the exported interfaces through this keeps the assertions typed against the
 * real contract — one shape, declared once in the service — instead of a hand-copied mirror
 * that would silently stop matching the day a field is added.
 */
type Serialized<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Serialized<U>[]
    : T extends object
      ? { [K in keyof T]: Serialized<T[K]> }
      : T;

type DetailBody = Serialized<OrganizationBillingDetail>;
type InvoiceListBody = Serialized<PaginatedResponse<OrganizationInvoiceRow>>;

/** The card `stripeStub` hands back — Stripe's snake_case wire shape, not the service's. */
const CARD_ON_FILE = { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2031 };
/** What `StripeService.getDefaultCard` maps {@link CARD_ON_FILE} to. */
const EXPECTED_CARD = { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2031 };

const PERIOD_START = new Date('2026-01-01T00:00:00.000Z');
const PERIOD_END = new Date('2026-02-01T00:00:00.000Z');
/** `createPayingOrganization`'s tenant default — named so scenario 1 can assert against it directly. */
const DEFAULT_ONBOARDED_AT = new Date('2025-11-02T09:30:00.000Z');

/**
 * Fixture values for scenario 1 and scenario 22's "would survive being deleted" fields
 * (`payer.avatarUrl`/`lastSeenAt`, a `billingContacts[]` entry's same, `subscription.trialEnd`) —
 * fields no scenario in this suite reads a real value for otherwise.
 */
const TRIAL_END = new Date('2026-01-20T00:00:00.000Z');
const OWNER_AVATAR_URL = 'https://cdn.officesync.test/avatars/story030-owner.png';
const OWNER_LAST_SEEN_AT = new Date('2026-01-25T08:00:00.000Z');
const ADMIN_AVATAR_URL = 'https://cdn.officesync.test/avatars/story030-admin.png';
const ADMIN_LAST_SEEN_AT = new Date('2026-01-26T08:00:00.000Z');

/**
 * STORY-030 (per-organization billing detail + invoice history) — EPIC-06's only live-Stripe
 * surface, proven against a real app + real database. See:
 * - `organization-billing.service.ts` / `back-office-billing.controller.ts` / `stripe.constants.ts`
 * - STORY-030-organization-billing-detail-api.md
 *
 * Same bootstrap and helper style as `backoffice-billing-lists.int-spec.ts` (`createTestApp`
 * boots the real `AppModule`, a `backofficeBearer` signer plus thin inline row factories).
 *
 * Two things this suite has to control that the list suites do not:
 *
 * 1. `STRIPE_SECRET_KEY`. `fetchDefaultCard` skips the call outright when the key is unset or
 *    still the `sk_test_dummy` placeholder, so a machine with no Stripe key configured would
 *    pass the "card unavailable" assertions for entirely the wrong reason and never execute
 *    the code under test. A test-mode key is planted before the app boots (ConfigModule's
 *    `validate` snapshots `process.env` once, at init) and restored afterwards.
 * 2. `STRIPE_CLIENT`. Overridden with a stub so that even a test that forgets to spy cannot
 *    reach the network — the spies below assert *call counts*, and a spy that keeps the real
 *    implementation (which is what the zero-call scenarios need) would otherwise dial Stripe.
 */
describe('STORY-030 back-office organization billing detail', () => {
  let ctx: TestContext;
  let stripeService: StripeService;
  let getDefaultCardSpy: jest.SpiedFunction<StripeService['getDefaultCard']>;
  let getOrCreateCustomerSpy: jest.SpiedFunction<StripeService['getOrCreateCustomer']>;

  const detailRoute = (tenantId: string) => `/back-office/billing/organizations/${tenantId}`;
  const invoicesRoute = (tenantId: string) => `/back-office/billing/organizations/${tenantId}/invoices`;

  const stripeStub = {
    customers: {
      retrieve: jest.fn(() =>
        Promise.resolve({
          deleted: false,
          invoice_settings: { default_payment_method: { type: 'card', card: CARD_ON_FILE } },
        }),
      ),
      create: jest.fn(() => Promise.resolve({ id: `cus_should_never_be_created_${randomUUID().slice(0, 8)}` })),
    },
    // The card read now asks the subscription for its default method first, since
    // that is where Checkout leaves it. Empty here, so these cases still exercise
    // the customer-level fallback the stub above provides.
    subscriptions: { list: jest.fn(() => Promise.resolve({ data: [] as Record<string, unknown>[] })) },
    paymentMethods: { list: jest.fn(() => Promise.resolve({ data: [] })), retrieve: jest.fn() },
  };

  const originalStripeKey = process.env.STRIPE_SECRET_KEY;

  beforeAll(async () => {
    // Test-mode and not the placeholder: `isStripeConfigured` true, `isStripeTestMode` true,
    // so the card read actually runs and `stripeDashboardUrl` carries the `test/` segment.
    process.env.STRIPE_SECRET_KEY = 'sk_test_story030_integration';
    ctx = await createTestApp((builder) => builder.overrideProvider(STRIPE_CLIENT).useValue(stripeStub));
    stripeService = ctx.app.get(StripeService);
  });

  afterAll(async () => {
    await ctx?.close();
    if (originalStripeKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originalStripeKey;
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
    stripeStub.customers.retrieve.mockClear();
    stripeStub.customers.create.mockClear();
    stripeStub.paymentMethods.list.mockClear();

    // Spied, not stubbed: the real `getDefaultCard` still runs (against `stripeStub`), so these
    // record what the service actually did rather than replacing the behaviour being asserted.
    // `getOrCreateCustomer` is the write STORY-030 forbids — spying on the resolved singleton is
    // what proves no code path reaches it, since `OrganizationBillingService` holds this very
    // instance.
    getDefaultCardSpy = jest.spyOn(stripeService, 'getDefaultCard');
    getOrCreateCustomerSpy = jest.spyOn(stripeService, 'getOrCreateCustomer');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ---- Row factories, matching backoffice-billing-lists.int-spec.ts's inline-helper style ----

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
   * A user plus their workspace membership. `users.role` has no `guest` value (it is the legacy
   * enum), so a guest membership is seeded against a `member` user row — `workspace_members.role`
   * is what every count in this story reads.
   */
  async function addMember(
    tenantId: string,
    role: WorkspaceRole,
    overrides: {
      membership?: Partial<Insert<typeof workspaceMembers>>;
      user?: Partial<Insert<typeof users>>;
    } = {},
  ) {
    const user = await createUser(ctx.db, tenantId, {
      role: role === 'guest' ? 'member' : role,
      ...overrides.user,
    });
    const [membership] = await ctx.db
      .insert(workspaceMembers)
      .values({
        tenantId,
        userId: user.id,
        role,
        status: 'active',
        joinedAt: new Date(),
        ...overrides.membership,
      })
      .returning();
    return { user, membership };
  }

  /** A tenant on the seeded `pro` plan with a Stripe customer, an owner, and a live billing period. */
  async function createPayingOrganization(
    overrides: {
      tenant?: Partial<Insert<typeof tenants>>;
      subscription?: Partial<Insert<typeof subscriptions>>;
      customerId?: string;
    } = {},
  ) {
    const tenant = await createTenant(ctx.db, {
      companyType: 'Agency',
      teamSize: '11-50',
      status: 'active',
      onboarded: true,
      onboardedAt: DEFAULT_ONBOARDED_AT,
      ...overrides.tenant,
    });
    const { user: owner } = await addMember(tenant.id, 'owner');
    await subscribeTenant(ctx.db, tenant.id, 'pro');
    await ctx.db
      .update(subscriptions)
      .set({
        status: 'active',
        stripeCustomerId: overrides.customerId ?? `cus_story030_${randomUUID().slice(0, 8)}`,
        stripeSubscriptionId: `sub_story030_${randomUUID().slice(0, 8)}`,
        currentPeriodStart: PERIOD_START,
        currentPeriodEnd: PERIOD_END,
        cancelAtPeriodEnd: false,
        ...overrides.subscription,
      })
      .where(eq(subscriptions.tenantId, tenant.id));

    const [subscription] = await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenant.id));
    return { tenant, owner, subscription };
  }

  async function getDetail(auth: string, tenantId: string, query: Record<string, string> = {}): Promise<DetailBody> {
    const res = await request(ctx.server).get(detailRoute(tenantId)).query(query).set('Authorization', auth);
    expect(res.status).toBe(200);
    return body<DetailBody>(res).data;
  }

  // ===================== STORY-030 — the twelve numbered scenarios =====================

  it('1. Full paying org — a tenant with a Pro subscription, two paid invoices and one open invoice reports correct lifetimeCollectedCents, outstandingCents, lastPaymentAt, nextRenewalAt, and hasEverPaid: true', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);

    const { tenant, owner, subscription } = await createPayingOrganization({
      subscription: { trialEnd: TRIAL_END },
    });
    // `owner`/`admin` are otherwise created with null `avatarUrl`/`lastSeenAt` (see
    // setup/factories.ts's `createUser`) — set here so scenario 22's "eight AC-named fields"
    // have a real, non-null value asserted somewhere, not just their presence.
    await ctx.db
      .update(users)
      .set({ avatarUrl: OWNER_AVATAR_URL, lastSeenAt: OWNER_LAST_SEEN_AT })
      .where(eq(users.id, owner.id));
    const { user: admin } = await addMember(tenant.id, 'admin', {
      user: { avatarUrl: ADMIN_AVATAR_URL, lastSeenAt: ADMIN_LAST_SEEN_AT },
    });
    await addMember(tenant.id, 'guest');
    await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
    await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });

    const firstPaidAt = new Date('2025-12-01T10:00:00.000Z');
    const lastPaidAt = new Date('2026-01-01T10:00:00.000Z');
    await createInvoice(ctx.db, tenant.id, {
      amountDue: 1000,
      amountPaid: 1000,
      status: 'paid',
      paidAt: firstPaidAt,
      createdAt: firstPaidAt,
    });
    await createInvoice(ctx.db, tenant.id, {
      amountDue: 2000,
      amountPaid: 2000,
      status: 'paid',
      paidAt: lastPaidAt,
      createdAt: lastPaidAt,
    });
    await createInvoice(ctx.db, tenant.id, {
      amountDue: 500,
      amountPaid: 0,
      status: 'open',
      paidAt: null,
      createdAt: new Date('2026-01-15T10:00:00.000Z'),
    });

    const detail = await getDetail(auth, tenant.id);

    expect(detail.organization).toMatchObject({
      id: tenant.id,
      name: tenant.name,
      companyType: 'Agency',
      teamSize: '11-50',
      status: 'active',
      onboarded: true,
      onboardedAt: DEFAULT_ONBOARDED_AT.toISOString(),
      deletedAt: null,
      memberCount: 2, // owner + admin; the guest is counted separately
      guestCount: 1,
      projectCount: 2,
    });

    expect(detail.payer).toMatchObject({
      userId: owner.id,
      displayName: owner.displayName,
      email: owner.email,
      avatarUrl: OWNER_AVATAR_URL,
      lastSeenAt: OWNER_LAST_SEEN_AT.toISOString(),
      isMicrosoftAccount: true,
    });
    expect(detail.payerMissing).toBe(false);
    expect(detail.billingContacts).toHaveLength(1);
    expect(detail.billingContacts[0]).toMatchObject({
      userId: admin.id,
      displayName: admin.displayName,
      email: admin.email,
      avatarUrl: ADMIN_AVATAR_URL,
      lastSeenAt: ADMIN_LAST_SEEN_AT.toISOString(),
      isMicrosoftAccount: true,
    });

    expect(detail.customer).toEqual({
      stripeCustomerId: subscription.stripeCustomerId,
      stripeSubscriptionId: subscription.stripeSubscriptionId,
      stripeDashboardUrl: `https://dashboard.stripe.com/test/customers/${subscription.stripeCustomerId}`,
    });

    expect(detail.subscription).toMatchObject({
      planCode: 'pro',
      planName: 'Pro',
      status: 'active',
      interval: 'month',
      currentPeriodStart: PERIOD_START.toISOString(),
      currentPeriodEnd: PERIOD_END.toISOString(),
      trialEnd: TRIAL_END.toISOString(),
      cancelAtPeriodEnd: false,
      hasLimitsOverride: false,
    });
    expect(detail.subscription.effectiveLimits).toMatchObject({ maxProjects: 10, guestsEnabled: true });

    expect(detail.payments.byCurrency).toEqual([
      {
        currency: 'USD',
        lifetimeCollectedCents: 3000,
        outstandingCents: 500,
        invoiceCount: 3,
        paidCount: 2,
        openCount: 1,
        failedCount: 0,
        voidCount: 0,
      },
    ]);
    expect(detail.payments.lastPaymentAt).toBe(lastPaidAt.toISOString());
    expect(detail.payments.lastInvoiceStatus).toBe('open'); // the newest invoice, not the newest payment
    expect(detail.payments.nextRenewalAt).toBe(PERIOD_END.toISOString());
    expect(detail.payments.hasEverPaid).toBe(true);

    expect(detail.card).toEqual(EXPECTED_CARD);
    expect(detail.cardUnavailable).toBe(false);
    expect(getDefaultCardSpy).toHaveBeenCalledTimes(1); // exactly one live Stripe read per detail read
  });

  it('2. Free org, no billing rows — well-formed 200, status: none, empty byCurrency, card: null, no Stripe call made (spy asserts zero calls)', async () => {
    const staff = await createBackofficeUser({ role: 'read_only' });
    const auth = backofficeBearer(staff.id);

    const tenant = await createTenant(ctx.db, { companyType: null, teamSize: null, status: 'onboarding' });
    const { user: owner } = await addMember(tenant.id, 'owner');

    const detail = await getDetail(auth, tenant.id);

    expect(detail.organization).toMatchObject({
      id: tenant.id,
      companyType: null,
      teamSize: null,
      memberCount: 1,
      guestCount: 0,
      projectCount: 0,
    });
    expect(detail.payer?.userId).toBe(owner.id);
    expect(detail.billingContacts).toEqual([]);

    expect(detail.customer).toEqual({
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      stripeDashboardUrl: null,
    });
    expect(detail.subscription).toMatchObject({
      planCode: 'free',
      planName: 'Free',
      status: 'none',
      interval: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      trialEnd: null,
      cancelAtPeriodEnd: false,
      hasLimitsOverride: false,
    });
    // No `plans` row exists in this fixture at all, so EntitlementsService falls back to the
    // FREE_LIMITS constant — the response is still complete, never partial.
    expect(detail.subscription.effectiveLimits).toEqual(FREE_LIMITS);

    expect(detail.payments).toEqual({
      byCurrency: [],
      lastPaymentAt: null,
      lastInvoiceStatus: null,
      nextRenewalAt: null,
      hasEverPaid: false,
    });

    expect(detail.card).toBeNull();
    // Not a degraded read: "this organization has no card" is knowledge.
    expect(detail.cardUnavailable).toBe(false);
    expect(getDefaultCardSpy).not.toHaveBeenCalled();
    expect(stripeStub.customers.retrieve).not.toHaveBeenCalled();
    expect(stripeStub.paymentMethods.list).not.toHaveBeenCalled();
  });

  it('3. Stripe down / unconfigured — getDefaultCard throws ⇒ 200 with card: null, cardUnavailable: true; the rest of the payload is intact', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const { tenant, owner, subscription } = await createPayingOrganization();
    await addMember(tenant.id, 'admin');
    await createInvoice(ctx.db, tenant.id, { amountDue: 2500, amountPaid: 2500, status: 'paid', paidAt: PERIOD_START });

    getDefaultCardSpy.mockRejectedValue(new Error('Stripe request timed out'));

    const detail = await getDetail(auth, tenant.id);

    expect(detail.card).toBeNull();
    expect(detail.cardUnavailable).toBe(true);
    expect(getDefaultCardSpy).toHaveBeenCalledWith(subscription.stripeCustomerId);

    // Every other section still fully populated — a Stripe outage degrades one field, not the page.
    expect(detail.organization).toMatchObject({ id: tenant.id, name: tenant.name, memberCount: 2 });
    expect(detail.payer).toMatchObject({ userId: owner.id });
    expect(detail.payerMissing).toBe(false);
    expect(detail.billingContacts).toHaveLength(1);
    expect(detail.customer.stripeCustomerId).toBe(subscription.stripeCustomerId);
    expect(detail.customer.stripeDashboardUrl).toContain(subscription.stripeCustomerId);
    expect(detail.subscription).toMatchObject({ planCode: 'pro', status: 'active' });
    expect(detail.subscription.effectiveLimits).toMatchObject({ maxProjects: 10 });
    expect(detail.payments.byCurrency).toHaveLength(1);
    expect(detail.payments.hasEverPaid).toBe(true);
    expect(detail.payments.nextRenewalAt).toBe(PERIOD_END.toISOString());
  });

  it('4. No customer created — spy asserts getOrCreateCustomer is never invoked by either route', async () => {
    const staff = await createBackofficeUser({ role: 'super_admin' });
    const auth = backofficeBearer(staff.id);

    // Every fixture shape the two routes can meet: a customer on file, no customer at all, and a
    // soft-deleted organization reached through the includeDeleted escape hatch.
    const { tenant: paying } = await createPayingOrganization();
    await createInvoice(ctx.db, paying.id, { amountDue: 1000, amountPaid: 1000, status: 'paid' });

    const free = await createTenant(ctx.db);
    await addMember(free.id, 'owner');

    const deleted = await createTenant(ctx.db, { deletedAt: new Date('2026-03-01T00:00:00.000Z') });
    await addMember(deleted.id, 'owner');

    const calls: { route: string; query: Record<string, string> }[] = [
      { route: detailRoute(paying.id), query: {} },
      { route: invoicesRoute(paying.id), query: {} },
      { route: detailRoute(free.id), query: {} },
      { route: invoicesRoute(free.id), query: {} },
      { route: detailRoute(deleted.id), query: { includeDeleted: 'true' } },
      { route: invoicesRoute(deleted.id), query: { includeDeleted: 'true' } },
    ];
    for (const call of calls) {
      const res = await request(ctx.server).get(call.route).query(call.query).set('Authorization', auth);
      expect(res.status).toBe(200);
    }

    expect(getOrCreateCustomerSpy).not.toHaveBeenCalled();
    // The underlying write, too: nothing may mint a Customer object from a GET.
    expect(stripeStub.customers.create).not.toHaveBeenCalled();
    // The invoices route makes no Stripe call at all; only the three detail reads do, and only
    // the one organization that has a customer id.
    expect(getDefaultCardSpy).toHaveBeenCalledTimes(1);
  });

  it('5. Multi-currency — invoices in USD and EUR produce two byCurrency entries with independent totals; no combined field exists', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    await createInvoice(ctx.db, tenant.id, { currency: 'USD', amountDue: 1000, amountPaid: 1000, status: 'paid' });
    await createInvoice(ctx.db, tenant.id, { currency: 'USD', amountDue: 400, amountPaid: 0, status: 'open' });
    await createInvoice(ctx.db, tenant.id, { currency: 'EUR', amountDue: 7000, amountPaid: 7000, status: 'paid' });
    await createInvoice(ctx.db, tenant.id, { currency: 'EUR', amountDue: 900, amountPaid: 0, status: 'uncollectible' });

    const detail = await getDetail(auth, tenant.id);

    const byCurrency = new Map(detail.payments.byCurrency.map((bucket) => [bucket.currency, bucket]));
    expect(detail.payments.byCurrency).toHaveLength(2);
    expect(byCurrency.get('USD')).toMatchObject({
      lifetimeCollectedCents: 1000,
      outstandingCents: 400,
      invoiceCount: 2,
      paidCount: 1,
      openCount: 1,
      failedCount: 0,
    });
    expect(byCurrency.get('EUR')).toMatchObject({
      lifetimeCollectedCents: 7000,
      outstandingCents: 900,
      invoiceCount: 2,
      paidCount: 1,
      openCount: 0,
      failedCount: 1,
    });

    // Positively enumerate the allowed keys — proves no blended cross-currency total field
    // exists anywhere in `payments`, not merely that we did not happen to read one.
    expect(Object.keys(detail.payments).sort()).toEqual(
      ['byCurrency', 'hasEverPaid', 'lastInvoiceStatus', 'lastPaymentAt', 'nextRenewalAt'].sort(),
    );
    for (const bucket of detail.payments.byCurrency) {
      expect(Object.keys(bucket).sort()).toEqual(
        [
          'currency',
          'failedCount',
          'invoiceCount',
          'lifetimeCollectedCents',
          'openCount',
          'outstandingCents',
          'paidCount',
          'voidCount',
        ].sort(),
      );
    }
  });

  it('6. Overpayment — amount_paid > amount_due yields outstandingCents: 0, not a negative number', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    // A Stripe credit note or a double payment: the invoice is still `open`, but more money
    // arrived than was asked for.
    await createInvoice(ctx.db, tenant.id, { currency: 'USD', amountDue: 1000, amountPaid: 2500, status: 'open' });

    const detail = await getDetail(auth, tenant.id);

    const [usd] = detail.payments.byCurrency;
    expect(usd.outstandingCents).toBe(0);
    expect(usd.outstandingCents).toBeGreaterThanOrEqual(0);
    expect(usd.lifetimeCollectedCents).toBe(2500);
    expect(detail.payments.hasEverPaid).toBe(true); // money arrived even though nothing is `paid`
  });

  it('6b. Absurd amounts — extreme, negative and net-negative invoice amounts still clamp to a finite, non-negative outstanding balance', async () => {
    // `invoices.amount_due` / `amount_paid` carry no CHECK constraint, and rows arrive from
    // Stripe webhooks and manual back-fills alike — so a negative "credit" amount or a
    // near-int4-max figure is bad data the read has to survive, not a hypothetical. This
    // exercises the SQL expression that actually serves the value; there is no JS mirror to
    // hide behind.
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    // USD: a huge genuine balance alongside a mis-recorded negative "credit" line.
    await createInvoice(ctx.db, tenant.id, {
      currency: 'USD',
      amountDue: 2_000_000_000,
      amountPaid: 0,
      status: 'open',
    });
    await createInvoice(ctx.db, tenant.id, { currency: 'USD', amountDue: -50_000, amountPaid: 0, status: 'open' });
    await createInvoice(ctx.db, tenant.id, {
      currency: 'USD',
      amountDue: 100,
      amountPaid: 147_000_000,
      status: 'paid',
    });

    // EUR: every open invoice nets negative, so the whole bucket must clamp rather than report
    // a negative amount owed.
    await createInvoice(ctx.db, tenant.id, { currency: 'EUR', amountDue: 0, amountPaid: 900_000, status: 'open' });
    await createInvoice(ctx.db, tenant.id, { currency: 'EUR', amountDue: -1, amountPaid: 0, status: 'uncollectible' });

    const detail = await getDetail(auth, tenant.id);

    const byCurrency = new Map(detail.payments.byCurrency.map((bucket) => [bucket.currency, bucket]));
    expect(byCurrency.get('USD')).toMatchObject({
      lifetimeCollectedCents: 147_000_000,
      outstandingCents: 1_999_950_000, // 2_000_000_000 + (-50_000)
    });
    expect(byCurrency.get('EUR')).toMatchObject({ outstandingCents: 0 });

    for (const bucket of detail.payments.byCurrency) {
      expect(Number.isFinite(bucket.outstandingCents)).toBe(true);
      expect(Number.isFinite(bucket.lifetimeCollectedCents)).toBe(true);
      expect(bucket.outstandingCents).toBeGreaterThanOrEqual(0);
    }
  });

  it('7. Owner-less workspace — payer: null, payerMissing: true, 200 (no throw)', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const tenant = await createTenant(ctx.db);
    const { user: admin } = await addMember(tenant.id, 'admin');
    await addMember(tenant.id, 'member');

    const detail = await getDetail(auth, tenant.id);

    expect(detail.payer).toBeNull();
    expect(detail.payerMissing).toBe(true);
    // The rest of the page still renders, including who *could* act on billing.
    expect(detail.billingContacts.map((contact) => contact.userId)).toEqual([admin.id]);
    expect(detail.organization.memberCount).toBe(2);
    expect(detail.subscription.status).toBe('none');
  });

  it('8. Invoice pagination + filter — status=paid returns only paid; meta is correct; ordering is created_at desc', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();
    const { tenant: other } = await createPayingOrganization();

    const base = Date.parse('2026-01-01T00:00:00.000Z');
    const seeded: Awaited<ReturnType<typeof createInvoice>>[] = [];
    for (let i = 0; i < 5; i++) {
      seeded.push(
        await createInvoice(ctx.db, tenant.id, {
          amountDue: 100 * (i + 1),
          amountPaid: i % 2 === 0 ? 100 * (i + 1) : 0,
          status: i % 2 === 0 ? 'paid' : 'open',
          billingReason: 'subscription_cycle',
          hostedInvoiceUrl: `https://invoice.stripe.test/${i}`,
          invoicePdfUrl: `https://invoice.stripe.test/${i}.pdf`,
          paidAt: i % 2 === 0 ? new Date(base + i * 86_400_000) : null,
          createdAt: new Date(base + i * 86_400_000),
        }),
      );
    }
    // Another organization's invoice must never appear in this one's history.
    await createInvoice(ctx.db, other.id, { amountDue: 9999, amountPaid: 9999, status: 'paid' });

    const newestFirst = [...seeded].reverse().map((invoice) => invoice.id);
    const paidNewestFirst = [seeded[4].id, seeded[2].id, seeded[0].id];

    const page1Res = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ page: 1, limit: 2 })
      .set('Authorization', auth);
    expect(page1Res.status).toBe(200);
    const page1 = body<InvoiceListBody>(page1Res).data;
    expect(page1.meta).toEqual({
      page: 1,
      limit: 2,
      total: 5,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    expect(page1.data.map((row) => row.id)).toEqual(newestFirst.slice(0, 2));
    expect(page1.data[0]).toMatchObject({
      currency: 'USD',
      status: 'paid',
      billingReason: 'subscription_cycle',
      hostedInvoiceUrl: 'https://invoice.stripe.test/4',
      invoicePdfUrl: 'https://invoice.stripe.test/4.pdf',
      amountDue: 500,
      amountPaid: 500,
      // A real, non-null value — not just presence — for the one AC-named invoice-row field
      // (`paidAt`) nothing else in this suite reads.
      paidAt: new Date(base + 4 * 86_400_000).toISOString(),
    });

    const page3Res = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ page: 3, limit: 2 })
      .set('Authorization', auth);
    const page3 = body<InvoiceListBody>(page3Res).data;
    expect(page3.data.map((row) => row.id)).toEqual(newestFirst.slice(4));
    expect(page3.meta).toMatchObject({ page: 3, hasNextPage: false, hasPreviousPage: true });

    const paidRes = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ status: 'paid', limit: 100 })
      .set('Authorization', auth);
    expect(paidRes.status).toBe(200);
    const paid = body<InvoiceListBody>(paidRes).data;
    expect(paid.meta.total).toBe(3);
    expect(paid.data.every((row) => row.status === 'paid')).toBe(true);
    // Ordering holds across the whole filtered set, not just page 1.
    expect(paid.data.map((row) => row.id)).toEqual(paidNewestFirst);

    const badStatusRes = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ status: 'not-a-status' })
      .set('Authorization', auth);
    expect(badStatusRes.status).toBe(400);

    const overLimitRes = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ limit: 1000 })
      .set('Authorization', auth);
    expect(overLimitRes.status).toBe(400);
  });

  it('9. 404s — random UUID → 404; soft-deleted tenant → 404, and includeDeleted=true → 200 with deletedAt set; non-UUID param → 400', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const missingId = randomUUID();
    const missingRes = await request(ctx.server).get(detailRoute(missingId)).set('Authorization', auth);
    expect(missingRes.status).toBe(404);
    expect(errorBody(missingRes).message).toBe('Organization not found');
    expect((await request(ctx.server).get(invoicesRoute(missingId)).set('Authorization', auth)).status).toBe(404);

    const deletedAt = new Date('2026-04-01T12:00:00.000Z');
    const { tenant } = await createPayingOrganization({ tenant: { deletedAt } });
    await createInvoice(ctx.db, tenant.id, { amountDue: 1000, amountPaid: 1000, status: 'paid' });

    expect((await request(ctx.server).get(detailRoute(tenant.id)).set('Authorization', auth)).status).toBe(404);
    expect((await request(ctx.server).get(invoicesRoute(tenant.id)).set('Authorization', auth)).status).toBe(404);

    const detail = await getDetail(auth, tenant.id, { includeDeleted: 'true' });
    expect(detail.organization.deletedAt).toBe(deletedAt.toISOString());
    expect(detail.organization.id).toBe(tenant.id);

    const deletedInvoicesRes = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ includeDeleted: 'true' })
      .set('Authorization', auth);
    expect(deletedInvoicesRes.status).toBe(200);
    expect(body<InvoiceListBody>(deletedInvoicesRes).data.meta.total).toBe(1);

    const badParamRes = await request(ctx.server).get(detailRoute('not-a-uuid')).set('Authorization', auth);
    expect(badParamRes.status).toBe(400);
    expect((await request(ctx.server).get(invoicesRoute('not-a-uuid')).set('Authorization', auth)).status).toBe(400);
  });

  it('10. Audit row — a successful detail read inserts exactly one backoffice_audit_logs row with the viewed tenant_id and the staff actor id; an audit insert failure still returns 200', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    expect((await request(ctx.server).get(detailRoute(tenant.id)).set('Authorization', auth)).status).toBe(200);

    const allRows = await ctx.db.select().from(backofficeAuditLogs);
    expect(allRows).toHaveLength(1);
    expect(allRows[0]).toMatchObject({
      actorBackofficeUserId: staff.id,
      tenantId: tenant.id, // unlike the cross-tenant list reads, this row names the viewed org
      action: 'billing.organization.read',
      entityType: 'tenant',
      entityId: tenant.id,
      route: `GET ${detailRoute(tenant.id)}`,
    });

    // The invoices route is audited separately, under its own action.
    expect((await request(ctx.server).get(invoicesRoute(tenant.id)).set('Authorization', auth)).status).toBe(200);
    const invoiceAudit = await ctx.db
      .select()
      .from(backofficeAuditLogs)
      .where(
        and(
          eq(backofficeAuditLogs.actorBackofficeUserId, staff.id),
          eq(backofficeAuditLogs.action, 'billing.organization.invoices.list'),
        ),
      );
    expect(invoiceAudit).toHaveLength(1);
    expect(invoiceAudit[0].tenantId).toBe(tenant.id);

    // A 404 must not leave a row claiming this organization's billing was viewed.
    await ctx.db.delete(backofficeAuditLogs);
    expect((await request(ctx.server).get(detailRoute(randomUUID())).set('Authorization', auth)).status).toBe(404);
    expect((await request(ctx.server).get(invoicesRoute(randomUUID())).set('Authorization', auth)).status).toBe(404);
    expect(await ctx.db.select().from(backofficeAuditLogs)).toHaveLength(0);

    // A failing audit write must not turn a successful staff read into a 500. Forced at the
    // database — `logRead` swallows the error, so stubbing the service would prove nothing
    // about the path that actually runs.
    await ctx.db.execute(
      sql`ALTER TABLE backoffice_audit_logs ADD CONSTRAINT story030_audit_write_fails CHECK (false) NOT VALID`,
    );
    try {
      const res = await request(ctx.server).get(detailRoute(tenant.id)).set('Authorization', auth);
      expect(res.status).toBe(200);
      expect(body<DetailBody>(res).data.organization.id).toBe(tenant.id);
    } finally {
      await ctx.db.execute(sql`ALTER TABLE backoffice_audit_logs DROP CONSTRAINT story030_audit_write_fails`);
    }
    expect(await ctx.db.select().from(backofficeAuditLogs)).toHaveLength(0);
  });

  it('11. No content leakage — response snapshot contains no project/task/email/chat strings', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const PROJECT_SENTINEL = 'Confidential-Acquisition-Roadmap-STORY030';
    const TASK_SENTINEL = 'Draft-the-termination-letter-STORY030';

    const { tenant, owner } = await createPayingOrganization();
    const project = await createProject(
      ctx.db,
      { tenantId: tenant.id, createdBy: owner.id },
      { name: PROJECT_SENTINEL },
    );
    await createTask(
      ctx.db,
      { tenantId: tenant.id, createdBy: owner.id, projectId: project.id },
      { name: TASK_SENTINEL },
    );
    await createInvoice(ctx.db, tenant.id, { amountDue: 1000, amountPaid: 1000, status: 'paid' });

    const detailRes = await request(ctx.server).get(detailRoute(tenant.id)).set('Authorization', auth);
    expect(detailRes.status).toBe(200);
    const invoicesRes = await request(ctx.server).get(invoicesRoute(tenant.id)).set('Authorization', auth);
    expect(invoicesRes.status).toBe(200);

    for (const res of [detailRes, invoicesRes]) {
      const raw = JSON.stringify(res.body);
      expect(raw).not.toContain(PROJECT_SENTINEL);
      expect(raw).not.toContain(TASK_SENTINEL);
    }

    // The project is visible only as a number.
    expect(body<DetailBody>(detailRes).data.organization.projectCount).toBe(1);
  });

  it("12. Authority — the workspace's own owner, presenting a valid customer JWT, → 401; the customer app has no route to these endpoints at all", async () => {
    const { tenant, auth: customer } = await createTenantWithUser(ctx.db, { role: 'owner' });

    for (const route of [detailRoute(tenant.id), invoicesRoute(tenant.id)]) {
      const res = await request(ctx.server).get(route).set('Authorization', bearer(customer));
      expect(res.status).toBe(401);
      expect(errorBody(res).message).toBe('Back-office authentication required');
    }

    // Not even an unauthenticated probe leaks the organization's existence.
    expect((await request(ctx.server).get(detailRoute(tenant.id))).status).toBe(401);
    expect(await ctx.db.select().from(backofficeAuditLogs)).toHaveLength(0);
  });

  // ===================== Adversarial-review regression coverage (STORY-030 fixes) =====================

  it('13. int8 boundary — two paid invoices whose amount_paid sums to exactly one past int4 max report lifetimeCollectedCents correctly, not a 500', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    // Each row comfortably fits int4 (`amount_paid` is `integer`) — it is only the SQL `SUM`
    // that crosses 2^31 - 1. Casting that sum back to `::int` (the pre-fix behaviour) raises
    // `22003 integer out of range` and 500s the whole page; `::bigint` must not.
    const HALF = 1_073_741_824; // 2^30
    await createInvoice(ctx.db, tenant.id, { amountDue: HALF, amountPaid: HALF, status: 'paid' });
    await createInvoice(ctx.db, tenant.id, { amountDue: HALF, amountPaid: HALF, status: 'paid' });

    const res = await request(ctx.server).get(detailRoute(tenant.id)).set('Authorization', auth);
    expect(res.status).toBe(200); // not the 500 an `::int` overflow would raise
    const detail = body<DetailBody>(res).data;
    const [usd] = detail.payments.byCurrency;
    expect(usd.lifetimeCollectedCents).toBe(2_147_483_648); // one past 2^31 - 1
  });

  it('13b. int8 boundary — two open invoices whose amount_due sums to 3e9 report outstandingCents correctly, not a 500', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    const HALF = 1_500_000_000; // each row well within int4
    await createInvoice(ctx.db, tenant.id, { amountDue: HALF, amountPaid: 0, status: 'open' });
    await createInvoice(ctx.db, tenant.id, { amountDue: HALF, amountPaid: 0, status: 'open' });

    const res = await request(ctx.server).get(detailRoute(tenant.id)).set('Authorization', auth);
    expect(res.status).toBe(200);
    const detail = body<DetailBody>(res).data;
    const [usd] = detail.payments.byCurrency;
    expect(usd.outstandingCents).toBe(3_000_000_000);
  });

  it('14. Negative amount_paid — a single invoice with amountPaid: -5000 clamps lifetimeCollectedCents to 0, never negative', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    await createInvoice(ctx.db, tenant.id, { amountDue: 0, amountPaid: -5000, status: 'paid' });

    const detail = await getDetail(auth, tenant.id);
    const [usd] = detail.payments.byCurrency;
    expect(usd.lifetimeCollectedCents).toBeGreaterThanOrEqual(0);
    expect(usd.lifetimeCollectedCents).toBe(0);
  });

  it("15. hasLimitsOverride truth — no override, a real partial override, and a JSON `null` override all report correctly, matching getLimits's {...base, ...override} precedence", async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();
    const proLimits = PLAN_SEEDS.find((seed) => seed.code === 'pro')!.limits;

    // (a) No override at all.
    const noOverride = await getDetail(auth, tenant.id);
    expect(noOverride.subscription.hasLimitsOverride).toBe(false);
    expect(noOverride.subscription.effectiveLimits).toEqual(proLimits);

    // (b) A real, partial override — exercises getLimits's `{...base, ...override}` precedence:
    // only the overridden field changes, everything else still comes from the Pro plan.
    await ctx.db
      .update(subscriptions)
      .set({ limitsOverride: { maxProjects: 999 } })
      .where(eq(subscriptions.tenantId, tenant.id));
    const withOverride = await getDetail(auth, tenant.id);
    expect(withOverride.subscription.hasLimitsOverride).toBe(true);
    expect(withOverride.subscription.effectiveLimits).toEqual({ ...proLimits, maxProjects: 999 });

    // (c) The JSON value `null` — SQL `IS NOT NULL` (a value is stored) but semantically no
    // override at all. Regression test for the `jsonb_typeof(...) <> 'null'` fix:
    // `EntitlementsService.getLimits` already treats this as absent (JS falsy `sub.limitsOverride`
    // decodes the jsonb `null` to a JS `null`), so `hasLimitsOverride` must agree rather than
    // claim a negotiated override that `effectiveLimits` does not reflect.
    await ctx.db.execute(sql`UPDATE subscriptions SET limits_override = 'null'::jsonb WHERE tenant_id = ${tenant.id}`);
    const jsonNullOverride = await getDetail(auth, tenant.id);
    expect(jsonNullOverride.subscription.hasLimitsOverride).toBe(false);
    expect(jsonNullOverride.subscription.effectiveLimits).toEqual(proLimits);
  });

  it('16. nextRenewalAt is null for a canceled subscription and for one flagged cancel_at_period_end, even though current_period_end is set; the happy path still returns it', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);

    // Happy path first, so the null branches below are not passing by returning null always.
    const { tenant: activeTenant } = await createPayingOrganization();
    const activeDetail = await getDetail(auth, activeTenant.id);
    expect(activeDetail.subscription.currentPeriodEnd).toBe(PERIOD_END.toISOString());
    expect(activeDetail.payments.nextRenewalAt).toBe(PERIOD_END.toISOString());

    const { tenant: canceledTenant } = await createPayingOrganization({ subscription: { status: 'canceled' } });
    const canceledDetail = await getDetail(auth, canceledTenant.id);
    expect(canceledDetail.subscription.currentPeriodEnd).toBe(PERIOD_END.toISOString());
    expect(canceledDetail.payments.nextRenewalAt).toBeNull();

    const { tenant: cancelingTenant } = await createPayingOrganization({ subscription: { cancelAtPeriodEnd: true } });
    const cancelingDetail = await getDetail(auth, cancelingTenant.id);
    expect(cancelingDetail.subscription.currentPeriodEnd).toBe(PERIOD_END.toISOString());
    expect(cancelingDetail.payments.nextRenewalAt).toBeNull();
  });

  it('17. Deactivated staff mid-session → 403 on both organization routes, even though the token is still valid — the only reachable 403, since every role holds organizations.read', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    expect((await request(ctx.server).get(detailRoute(tenant.id)).set('Authorization', auth)).status).toBe(200);

    await ctx.db.update(backofficeUsers).set({ isActive: false }).where(eq(backofficeUsers.id, staff.id));

    const detailRes = await request(ctx.server).get(detailRoute(tenant.id)).set('Authorization', auth);
    expect(detailRes.status).toBe(403);
    expect(errorBody(detailRes).message).toBe('Back-office access required');

    const invoicesRes = await request(ctx.server).get(invoicesRoute(tenant.id)).set('Authorization', auth);
    expect(invoicesRes.status).toBe(403);
    expect(errorBody(invoicesRes).message).toBe('Back-office access required');
  });

  it('18. Unconfigured Stripe key — isStripeConfigured() false skips the network call entirely: card: null, cardUnavailable: true, 200, and getDefaultCard is never invoked', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();
    await createInvoice(ctx.db, tenant.id, { amountDue: 1000, amountPaid: 1000, status: 'paid' });

    // `beforeAll` plants a real-looking `STRIPE_SECRET_KEY` at module scope so the rest of this
    // suite can exercise the configured branch; that means the branch every offline dev/CI
    // environment actually takes — `isStripeConfigured` false — is otherwise never executed.
    // Overriding `process.env` here would not reach `OrganizationBillingService`: ConfigModule's
    // `validate` snapshots `process.env` once, at app boot (see this suite's docstring), so the
    // one place left to make `ConfigService.get('STRIPE_SECRET_KEY')` return `undefined` for a
    // single request is the resolved singleton itself. Every other key must still resolve
    // normally — the guard chain (e.g. BACKOFFICE_JWT_SECRET) reads through the same instance.
    const configService = ctx.app.get(ConfigService);
    const realGetRef: unknown = configService.get.bind(configService);
    const realGet = realGetRef as (...args: unknown[]) => unknown;
    const getConfigSpy = jest.spyOn(configService, 'get');
    getConfigSpy.mockImplementation(((propertyPath: unknown, ...rest: unknown[]) => {
      if (propertyPath === 'STRIPE_SECRET_KEY') return undefined;
      return realGet(propertyPath, ...rest);
    }) as unknown as ConfigService['get']);

    try {
      const detail = await getDetail(auth, tenant.id);
      expect(detail.card).toBeNull();
      expect(detail.cardUnavailable).toBe(true);
      expect(getDefaultCardSpy).not.toHaveBeenCalled();
      expect(stripeStub.customers.retrieve).not.toHaveBeenCalled();
      expect(stripeStub.paymentMethods.list).not.toHaveBeenCalled();

      // Every other section is still intact — an unconfigured Stripe key degrades one field.
      expect(detail.organization.id).toBe(tenant.id);
      expect(detail.subscription.status).toBe('active');
    } finally {
      getConfigSpy.mockRestore();
    }

    // Restored: the real key must be back in effect for every later request in this suite.
    const restored = await getDetail(auth, tenant.id);
    expect(restored.card).toEqual(EXPECTED_CARD);
    expect(restored.cardUnavailable).toBe(false);
  });

  it('19. ?page out of range on the invoices route → 400 (1000001 and 1e21); a large-but-valid page still 200s with an empty data array', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();
    await createInvoice(ctx.db, tenant.id, { amountDue: 1000, amountPaid: 1000, status: 'paid' });

    const overMaxRes = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ page: 1_000_001 })
      .set('Authorization', auth);
    expect(overMaxRes.status).toBe(400);

    // `Number.isInteger(1e21)` is `true` — without the `@Max` ceiling this reaches Postgres in
    // exponent notation and 500s (see pagination.dto.ts). It must 400 instead.
    const exponentRes = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ page: '1e21' })
      .set('Authorization', auth);
    expect(exponentRes.status).toBe(400);

    const validRes = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ page: 1_000_000 })
      .set('Authorization', auth);
    expect(validRes.status).toBe(200);
    const valid = body<InvoiceListBody>(validRes).data;
    expect(valid.data).toEqual([]);
    expect(valid.meta).toMatchObject({ page: 1_000_000, limit: 10, total: 1 });
  });

  it('20. sortOrder=asc returns oldest-first on the invoices route; sortOrder omitted or desc returns newest-first', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    const base = Date.parse('2026-03-01T00:00:00.000Z');
    const oldest = await createInvoice(ctx.db, tenant.id, {
      amountDue: 100,
      amountPaid: 100,
      status: 'paid',
      createdAt: new Date(base),
    });
    const middle = await createInvoice(ctx.db, tenant.id, {
      amountDue: 200,
      amountPaid: 200,
      status: 'paid',
      createdAt: new Date(base + 86_400_000),
    });
    const newest = await createInvoice(ctx.db, tenant.id, {
      amountDue: 300,
      amountPaid: 300,
      status: 'paid',
      createdAt: new Date(base + 2 * 86_400_000),
    });

    const ascRes = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ sortOrder: 'asc' })
      .set('Authorization', auth);
    expect(ascRes.status).toBe(200);
    expect(body<InvoiceListBody>(ascRes).data.data.map((row) => row.id)).toEqual([oldest.id, middle.id, newest.id]);

    const defaultRes = await request(ctx.server).get(invoicesRoute(tenant.id)).set('Authorization', auth);
    expect(body<InvoiceListBody>(defaultRes).data.data.map((row) => row.id)).toEqual([newest.id, middle.id, oldest.id]);

    const descRes = await request(ctx.server)
      .get(invoicesRoute(tenant.id))
      .query({ sortOrder: 'desc' })
      .set('Authorization', auth);
    expect(body<InvoiceListBody>(descRes).data.data.map((row) => row.id)).toEqual([newest.id, middle.id, oldest.id]);
  });

  it('21. Payer agreement — the subscriptions list and the organization detail page name the same payer, even when two owner memberships share an identical created_at', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);

    const tenant = await createTenant(ctx.db);
    const firstOwner = await createUser(ctx.db, tenant.id, { role: 'owner' });
    const secondOwner = await createUser(ctx.db, tenant.id, { role: 'owner' });
    const sharedCreatedAt = new Date('2026-02-01T00:00:00.000Z');

    // Inserted together — as a backfill's single multi-row statement would — so both rows share
    // `created_at` to the microsecond, and with `id`s chosen so "first in the insert array" and
    // "smallest id" disagree. That is exactly what distinguishes the fixed (id-tiebreaking)
    // ordering both routes now share from the old, under-specified one.
    await ctx.db.insert(workspaceMembers).values([
      {
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        tenantId: tenant.id,
        userId: firstOwner.id,
        role: 'owner',
        status: 'active',
        joinedAt: sharedCreatedAt,
        createdAt: sharedCreatedAt,
      },
      {
        id: '00000000-0000-4000-8000-000000000000',
        tenantId: tenant.id,
        userId: secondOwner.id,
        role: 'owner',
        status: 'active',
        joinedAt: sharedCreatedAt,
        createdAt: sharedCreatedAt,
      },
    ]);

    const listRes = await request(ctx.server)
      .get('/back-office/billing/subscriptions')
      .query({ q: tenant.name })
      .set('Authorization', auth);
    expect(listRes.status).toBe(200);
    const listRow = body<PaginatedResponse<SubscriptionOverviewRow>>(listRes).data.data.find(
      (row) => row.tenantId === tenant.id,
    );
    expect(listRow).toBeDefined();

    const detail = await getDetail(auth, tenant.id);

    // The smallest-id row (secondOwner) is the one both routes must agree on.
    expect(detail.payer?.email).toBe(secondOwner.email);
    expect(listRow!.payerEmail).toBe(secondOwner.email);
    expect(listRow!.payerEmail).toBe(detail.payer?.email);
  });

  it('22. Key-set assertions — the detail object, organization, payer, and a billingContacts entry expose exactly their documented fields', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();
    await addMember(tenant.id, 'admin');

    const detail = await getDetail(auth, tenant.id);

    // Positively enumerate the allowed keys at each level, the same technique scenario 5 already
    // applies to `payments`/`byCurrency` — proves none of these fields can be dropped from the
    // response without a test failing.
    expect(Object.keys(detail).sort()).toEqual(
      [
        'organization',
        'payer',
        'payerMissing',
        'billingContacts',
        'customer',
        'subscription',
        'payments',
        'card',
        'cardUnavailable',
      ].sort(),
    );
    expect(Object.keys(detail.organization).sort()).toEqual(
      [
        'id',
        'name',
        'companyType',
        'teamSize',
        'status',
        'onboarded',
        'onboardedAt',
        'createdAt',
        'deletedAt',
        'memberCount',
        'guestCount',
        'projectCount',
      ].sort(),
    );
    expect(Object.keys(detail.payer!).sort()).toEqual(
      ['userId', 'displayName', 'email', 'avatarUrl', 'lastSeenAt', 'isMicrosoftAccount'].sort(),
    );
    expect(detail.billingContacts).toHaveLength(1);
    expect(Object.keys(detail.billingContacts[0]).sort()).toEqual(
      ['userId', 'displayName', 'email', 'avatarUrl', 'lastSeenAt', 'isMicrosoftAccount'].sort(),
    );
  });

  it('23. isMicrosoftAccount: false for a payer with no ms_user_id — createUser always sets one by default, so only the true branch is otherwise ever produced', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const tenant = await createTenant(ctx.db);
    const { user: owner } = await addMember(tenant.id, 'owner', { user: { msUserId: null } });

    const detail = await getDetail(auth, tenant.id);
    expect(detail.payer).toMatchObject({ userId: owner.id, isMicrosoftAccount: false });
  });

  // ===================== Coverage the story implies but does not number =====================

  it('A. byCurrency ordering is deterministic — the same organization reports its currency buckets in the same order on every request', async () => {
    const staff = await createBackofficeUser({ role: 'finance' });
    const auth = backofficeBearer(staff.id);
    const { tenant } = await createPayingOrganization();

    // Inserted out of alphabetical order on purpose: insertion order must not decide the
    // response order, or a two-currency organization reshuffles between page loads.
    for (const currency of ['USD', 'GBP', 'EUR', 'GBP', 'USD']) {
      await createInvoice(ctx.db, tenant.id, { currency, amountDue: 100, amountPaid: 100, status: 'paid' });
    }

    const first = await getDetail(auth, tenant.id);
    const second = await getDetail(auth, tenant.id);
    const third = await getDetail(auth, tenant.id);

    expect(first.payments.byCurrency.map((bucket) => bucket.currency)).toEqual(['EUR', 'GBP', 'USD']);
    expect(second.payments.byCurrency).toEqual(first.payments.byCurrency);
    expect(third.payments.byCurrency).toEqual(first.payments.byCurrency);
  });

  it('B. billingContacts cap — 12 admins yield exactly 10, and the same 10 in the same order on a repeat request', async () => {
    const staff = await createBackofficeUser({ role: 'support' });
    const auth = backofficeBearer(staff.id);

    const tenant = await createTenant(ctx.db);
    await addMember(tenant.id, 'owner');

    const base = Date.parse('2026-01-01T00:00:00.000Z');
    const admins: Awaited<ReturnType<typeof createUser>>[] = [];
    for (let i = 0; i < 12; i++) {
      // Explicit, spaced `created_at`: the cap is only meaningful over an ordered set, and
      // twelve inserts in the same millisecond would make "the first ten" arbitrary.
      const { user } = await addMember(tenant.id, 'admin', {
        membership: { createdAt: new Date(base + i * 60_000) },
      });
      admins.push(user);
    }

    const first = await getDetail(auth, tenant.id);
    const second = await getDetail(auth, tenant.id);

    expect(first.billingContacts).toHaveLength(10);
    expect(first.billingContacts.map((contact) => contact.userId)).toEqual(
      admins.slice(0, 10).map((admin) => admin.id),
    );
    // The cap must not be taken over an unordered set: a repeat request cannot return a
    // different ten of the twelve.
    expect(second.billingContacts.map((contact) => contact.userId)).toEqual(
      first.billingContacts.map((contact) => contact.userId),
    );
    expect(first.organization.memberCount).toBe(13); // owner + 12 admins
  });
});
