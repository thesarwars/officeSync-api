import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { Logger } from 'nestjs-pino';

import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { createPaginatedResponse } from '../../../common/dto/pagination.dto';
import type { PaginatedResponse } from '../../../common/dto/pagination.dto';
import {
  invoices,
  planIntervalEnum,
  plans,
  subscriptionStatusEnum,
  subscriptions,
} from '../../billing/schema/billing.schema';
import type { PlanLimits } from '../../billing/schema/billing.schema';
import { EntitlementsService } from '../../billing/entitlements.service';
import { StripeService } from '../../billing/stripe.service';
import { isStripeConfigured, stripeDashboardCustomerUrl } from '../../billing/stripe.constants';
import { projects } from '../../project/schema/project.schema';
import { tenants, tenantStatusEnum } from '../../tenant/schema/tenant.schema';
import { users } from '../../user/schema/user.schema';
import { workspaceMembers } from '../../workspace/schema/workspace-member.schema';
import { FREE_PLAN_CODE, FREE_PLAN_NAME } from './subscription-overview.service';
import type { SubscriptionOverviewStatus } from './dto/list-subscriptions.dto';
import type { InvoiceStatusValue, ListOrgInvoicesDto } from './dto/list-org-invoices.dto';

type TenantStatusValue = (typeof tenantStatusEnum.enumValues)[number];
type PlanIntervalValue = (typeof planIntervalEnum.enumValues)[number];
/** Real `subscription_status` values — excludes the synthetic `'none'` the response may report. */
type SubscriptionStatusValue = (typeof subscriptionStatusEnum.enumValues)[number];
type WorkspaceRoleValue = (typeof workspaceMembers.role.enumValues)[number];

/**
 * How many `admin` members the response carries. A presentation cap ("who else could act on
 * billing"), not a security boundary — the full member directory is the customer app's job.
 */
const MAX_BILLING_CONTACTS = 10;

/** Invoice statuses that represent money still owed — the only ones `outstandingCents` sums. */
const OUTSTANDING_INVOICE_STATUSES = ['open', 'uncollectible'] as const;

/**
 * Ceiling for every money aggregate below, in minor units.
 *
 * `invoices.amount_due`/`amount_paid` are `integer`, so each row fits in int4 — but their SUM
 * does not, and `SUM(integer)` returns `bigint` in Postgres. Casting that back to `::int`
 * raises `22003 integer out of range` above 2^31, which does not produce a wrong number: it
 * throws, the whole detail page 500s, no audit row is written, and this repo's exception
 * filter puts the failed SQL and its bound parameters in the response body. ~$21.5M of
 * lifetime billing reaches it in USD, and far less in Stripe's zero-decimal currencies —
 * ~2.1B VND is about US$82k.
 *
 * So the sums stay `bigint` in SQL and are clamped to the largest integer a JS `number` can
 * represent exactly, because that is what they are serialized as. Above this the response
 * would silently lose precision instead of erroring, which is the worse failure for a figure
 * an operator reads as money.
 */
const MAX_SAFE_AMOUNT_CENTS = Number.MAX_SAFE_INTEGER;

/**
 * How long the operator waits on Stripe before the card degrades to `cardUnavailable: true`.
 * Well under the SDK's 80s-per-request default so a slow third party cannot hold this page —
 * see `withCardReadDeadline`.
 */
const STRIPE_CARD_READ_TIMEOUT_MS = 5_000;

/** The two fixed invoice orderings — sort key and its tiebreaker always move together. */
const descendingInvoiceOrder = [desc(invoices.createdAt), desc(invoices.id)] as const;
const ascendingInvoiceOrder = [asc(invoices.createdAt), asc(invoices.id)] as const;

/** The `organization` section: identity and size, never workspace content (STORY-030). */
export interface OrganizationBillingOrganization {
  id: string;
  name: string;
  companyType: string | null;
  teamSize: string | null;
  status: TenantStatusValue;
  onboarded: boolean;
  onboardedAt: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
  memberCount: number;
  guestCount: number;
  /** A count only — no project names, ever. */
  projectCount: number;
}

/** The payer and each billing contact share one shape. */
export interface OrganizationBillingPerson {
  userId: string;
  displayName: string;
  email: string;
  avatarUrl: string | null;
  lastSeenAt: Date | null;
  /** `users.ms_user_id` is set — a Microsoft-authenticated account rather than a magic-link guest. */
  isMicrosoftAccount: boolean;
}

/** The `customer` section — Stripe identifiers plus the dashboard deep link. */
export interface OrganizationBillingCustomer {
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  stripeDashboardUrl: string | null;
}

/** The `subscription` section. `status` is `'none'` when the tenant has no `subscriptions` row. */
export interface OrganizationBillingSubscription {
  planCode: string;
  planName: string;
  status: SubscriptionOverviewStatus;
  interval: PlanIntervalValue | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  trialEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  hasLimitsOverride: boolean;
  /** Resolved by `EntitlementsService` — this service never re-implements the override/plan/free precedence. */
  effectiveLimits: PlanLimits;
}

/**
 * Invoice money for one currency. Every amount here is confined to its own currency bucket:
 * the response has no cross-currency total anywhere, by design (EPIC-06).
 */
export interface OrganizationPaymentsByCurrency {
  currency: string;
  /** `sum(amount_paid)` across every invoice in this currency. */
  lifetimeCollectedCents: number;
  /** `sum(amount_due - amount_paid)` over open/uncollectible invoices, clamped at 0. */
  outstandingCents: number;
  invoiceCount: number;
  paidCount: number;
  openCount: number;
  /** `uncollectible` — Stripe gave up collecting. */
  failedCount: number;
  voidCount: number;
}

/** The `payments` section. */
export interface OrganizationBillingPayments {
  byCurrency: OrganizationPaymentsByCurrency[];
  lastPaymentAt: Date | null;
  lastInvoiceStatus: InvoiceStatusValue | null;
  nextRenewalAt: Date | null;
  hasEverPaid: boolean;
}

/** The card on file, read live from Stripe and never stored. */
export interface OrganizationBillingCard {
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

/** `GET /back-office/billing/organizations/:tenantId` (STORY-030). */
export interface OrganizationBillingDetail {
  organization: OrganizationBillingOrganization;
  payer: OrganizationBillingPerson | null;
  /** The workspace has no owner membership — the page still renders (STORY-030 AC). */
  payerMissing: boolean;
  billingContacts: OrganizationBillingPerson[];
  customer: OrganizationBillingCustomer;
  subscription: OrganizationBillingSubscription;
  payments: OrganizationBillingPayments;
  card: OrganizationBillingCard | null;
  /** The live Stripe read could not be performed (no key, or Stripe errored/timed out). */
  cardUnavailable: boolean;
}

/** One row of `GET /back-office/billing/organizations/:tenantId/invoices` (STORY-030). */
export interface OrganizationInvoiceRow {
  id: string;
  amountDue: number;
  amountPaid: number;
  currency: string;
  status: InvoiceStatusValue;
  billingReason: string | null;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
  paidAt: Date | null;
  createdAt: Date;
}

/**
 * Soft-deleted organizations are hidden unless the caller asks for them explicitly. Exported
 * for `SubscriptionActivityService` (STORY-031), which resolves visibility through this
 * service rather than re-querying `tenants` itself.
 */
export interface OrganizationReadOptions {
  includeDeleted?: boolean;
}

/** The joined `tenants`/`subscriptions`/`plans` row backing the detail response. */
interface RawOrganizationRow {
  id: string;
  name: string;
  companyType: string | null;
  teamSize: string | null;
  status: TenantStatusValue;
  onboarded: boolean;
  onboardedAt: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
  subscriptionStatus: SubscriptionStatusValue | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  trialEnd: Date | null;
  cancelAtPeriodEnd: boolean | null;
  hasLimitsOverride: boolean;
  planCode: string | null;
  planName: string | null;
  planInterval: PlanIntervalValue | null;
}

/** A person row before it is split into payer vs. billing contacts. */
interface RawPersonRow extends OrganizationBillingPerson {
  role: WorkspaceRoleValue;
}

/**
 * OrganizationBillingService (EPIC-06, STORY-030)
 *
 * Everything the back office needs about **one** organization's billing: who pays, what they
 * pay for, what they have actually paid, what is outstanding, the card on file, and that
 * organization's invoice history. Read-only, and deliberately free of workspace content —
 * `projectCount` is a count, never a list of names.
 *
 * The only place in EPIC-06 that talks to Stripe live, and it does so at most once per detail
 * read (the card lookup). That call can never fail the page: see `fetchDefaultCard`. It also
 * never *writes* to Stripe — `getOrCreateCustomer` would mint a Customer object from a `GET`,
 * mutating a paying customer's billing state during a staff read, so the customer id is read
 * off `subscriptions` instead.
 *
 * Not a source of truth for entitlements — `effectiveLimits` comes from `EntitlementsService`
 * (EPIC-03's contract), never from a second implementation of the same precedence rules.
 */
@Injectable()
export class OrganizationBillingService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly config: ConfigService,
    private readonly entitlementsService: EntitlementsService,
    private readonly stripeService: StripeService,
    private readonly logger: Logger,
  ) {}

  /**
   * The full billing picture for one organization, or `null` when there is no such tenant —
   * or when it is soft-deleted and the caller did not ask for deleted records (the controller
   * turns both into a 404).
   *
   * A Free organization with no `subscriptions` row and no invoices returns a complete
   * payload, not a partial one: `subscription.status = 'none'`, `byCurrency: []`,
   * `card: null`, `hasEverPaid: false`, counts present.
   */
  async getOrganizationDetail(
    tenantId: string,
    opts: OrganizationReadOptions = {},
  ): Promise<OrganizationBillingDetail | null> {
    const row = await this.fetchOrganizationRow(tenantId, opts);
    if (!row) return null;

    // Batched: one query per section, all in flight together — never a query per row of a
    // section. The Stripe call joins the same batch because it is the slowest leg by an order
    // of magnitude and depends on nothing but the customer id already read above; it resolves
    // immediately, without touching the network, when there is no customer.
    const [counts, people, byCurrency, invoiceScalars, effectiveLimits, cardResult] = await Promise.all([
      this.fetchCounts(tenantId),
      this.fetchBillingPeople(tenantId),
      this.fetchPaymentsByCurrency(tenantId),
      this.fetchInvoiceScalars(tenantId),
      this.entitlementsService.getLimits(tenantId),
      this.fetchDefaultCard(row.stripeCustomerId, tenantId),
    ]);

    return {
      organization: {
        id: row.id,
        name: row.name,
        companyType: row.companyType,
        teamSize: row.teamSize,
        status: row.status,
        onboarded: row.onboarded,
        onboardedAt: row.onboardedAt,
        createdAt: row.createdAt,
        deletedAt: row.deletedAt,
        memberCount: counts.memberCount,
        guestCount: counts.guestCount,
        projectCount: counts.projectCount,
      },
      payer: people.payer,
      payerMissing: people.payer === null,
      billingContacts: people.billingContacts,
      customer: {
        stripeCustomerId: row.stripeCustomerId,
        stripeSubscriptionId: row.stripeSubscriptionId,
        stripeDashboardUrl: stripeDashboardCustomerUrl(row.stripeCustomerId, this.stripeSecretKey()),
      },
      subscription: {
        planCode: row.planCode ?? FREE_PLAN_CODE,
        planName: row.planName ?? FREE_PLAN_NAME,
        status: row.subscriptionStatus ?? 'none',
        interval: row.planInterval,
        currentPeriodStart: row.currentPeriodStart,
        currentPeriodEnd: row.currentPeriodEnd,
        trialEnd: row.trialEnd,
        cancelAtPeriodEnd: row.cancelAtPeriodEnd ?? false,
        hasLimitsOverride: row.hasLimitsOverride,
        effectiveLimits,
      },
      payments: {
        byCurrency,
        lastPaymentAt: invoiceScalars.lastPaymentAt,
        lastInvoiceStatus: invoiceScalars.lastInvoiceStatus,
        nextRenewalAt: this.resolveNextRenewalAt(row),
        hasEverPaid: invoiceScalars.hasEverPaid,
      },
      card: cardResult.card,
      cardUnavailable: cardResult.cardUnavailable,
    };
  }

  /**
   * That organization's invoices, newest first, optionally filtered by `status`. `null` when
   * the tenant does not exist (or is soft-deleted and `includeDeleted` was not set), so a
   * mistyped uuid 404s rather than reporting an empty invoice history — which an operator
   * would read as "this organization never paid us".
   */
  async listOrganizationInvoices(
    tenantId: string,
    dto: ListOrgInvoicesDto,
  ): Promise<PaginatedResponse<OrganizationInvoiceRow> | null> {
    // Deliberately the same resolver the detail route uses, columns and all: the two routes
    // must not disagree about whether an organization exists or is visible.
    const organization = await this.fetchOrganizationRow(tenantId, { includeDeleted: dto.includeDeleted });
    if (!organization) return null;

    const page = dto.page ?? 1;
    const limit = dto.limit ?? 10;
    const offset = (page - 1) * limit;
    // Newest first unless asked otherwise. `sortBy` is deliberately ignored — see the DTO.
    const direction = dto.sortOrder === 'asc' ? 'asc' : 'desc';

    const where = and(
      eq(invoices.tenantId, tenantId),
      isNull(invoices.deletedAt),
      dto.status ? eq(invoices.status, dto.status) : undefined,
    );

    const [total, data] = await Promise.all([
      this.countInvoices(where),
      this.db
        .select({
          id: invoices.id,
          amountDue: invoices.amountDue,
          amountPaid: invoices.amountPaid,
          currency: invoices.currency,
          status: invoices.status,
          billingReason: invoices.billingReason,
          hostedInvoiceUrl: invoices.hostedInvoiceUrl,
          invoicePdfUrl: invoices.invoicePdfUrl,
          paidAt: invoices.paidAt,
          createdAt: invoices.createdAt,
        })
        .from(invoices)
        .where(where)
        // `created_at` matches the `invoices_tenant_created_idx` index; `id` is the
        // tiebreaker. Without one, two invoices sharing a `created_at` (a Stripe webhook
        // batch writes several in the same millisecond) can order differently between the
        // page-1 and page-2 queries, so a row is repeated on one page and missing from the
        // other. The tiebreaker follows the same direction as the sort key — mixing them
        // would reintroduce the instability for the tied rows it exists to fix.
        .orderBy(...(direction === 'asc' ? ascendingInvoiceOrder : descendingInvoiceOrder))
        .limit(limit)
        .offset(offset),
    ]);

    return createPaginatedResponse(data, total, page, limit);
  }

  /**
   * Whether this organization is visible to a back-office read under `opts` — `false` when
   * there is no such tenant, or when it is soft-deleted and the caller did not ask for deleted
   * records. The single rule behind every 404 on this organization's page.
   *
   * Exists so a sibling read (STORY-031's activity timeline) can 404 identically without
   * re-implementing the query. It deliberately delegates to the *same* private resolver the
   * detail and invoice routes use — a second visibility query, however small, is a second
   * place for the rule to drift, and then the detail page, the invoices tab and the activity
   * tab could disagree about whether an organization exists.
   */
  async isOrganizationVisible(tenantId: string, opts: OrganizationReadOptions = {}): Promise<boolean> {
    return (await this.fetchOrganizationRow(tenantId, opts)) !== null;
  }

  /** `tenants LEFT JOIN subscriptions LEFT JOIN plans` — the left joins are what keep a Free organization visible. */
  private async fetchOrganizationRow(
    tenantId: string,
    opts: OrganizationReadOptions,
  ): Promise<RawOrganizationRow | null> {
    const [row] = await this.db
      .select({
        id: tenants.id,
        name: tenants.name,
        companyType: tenants.companyType,
        teamSize: tenants.teamSize,
        status: tenants.status,
        onboarded: tenants.onboarded,
        onboardedAt: tenants.onboardedAt,
        createdAt: tenants.createdAt,
        deletedAt: tenants.deletedAt,
        subscriptionStatus: subscriptions.status,
        stripeCustomerId: subscriptions.stripeCustomerId,
        stripeSubscriptionId: subscriptions.stripeSubscriptionId,
        currentPeriodStart: subscriptions.currentPeriodStart,
        currentPeriodEnd: subscriptions.currentPeriodEnd,
        trialEnd: subscriptions.trialEnd,
        cancelAtPeriodEnd: subscriptions.cancelAtPeriodEnd,
        // `jsonb_typeof(...) != 'null'` as well as SQL `IS NOT NULL`: a column holding the JSON
        // value `null` is not SQL NULL, but `EntitlementsService.getLimits` gates the override on
        // JS truthiness and so ignores it. Testing only `IS NOT NULL` here would tell the operator
        // this organization is on negotiated limits while `effectiveLimits` shows the plain plan
        // ones — the two fields sit next to each other in the response and would contradict.
        hasLimitsOverride: sql<boolean>`(${subscriptions.limitsOverride} IS NOT NULL AND jsonb_typeof(${subscriptions.limitsOverride}) <> 'null')`,
        planCode: plans.code,
        planName: plans.name,
        planInterval: plans.interval,
      })
      .from(tenants)
      // `subscriptions.tenant_id` is unique, so this join can never fan the tenant out.
      .leftJoin(subscriptions, and(eq(subscriptions.tenantId, tenants.id), isNull(subscriptions.deletedAt)))
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!row) return null;
    if (row.deletedAt !== null && !opts.includeDeleted) return null;

    return row;
  }

  /**
   * Member, guest, and project counts in one query. The member/guest split is the same
   * definition `SubscriptionOverviewService` uses — non-guest vs. guest, both `status='active'`
   * and not soft-deleted — so the list row and this page can never disagree about the size of
   * the same workspace. `projects` rides along as a scalar subquery rather than a second round
   * trip; it references no column of the outer aggregate, so it stays a constant expression.
   */
  private async fetchCounts(
    tenantId: string,
  ): Promise<{ memberCount: number; guestCount: number; projectCount: number }> {
    const projectCount = this.db
      .select({ count: sql<number>`count(*)` })
      .from(projects)
      .where(and(eq(projects.tenantId, tenantId), isNull(projects.deletedAt)));

    const [row] = await this.db
      .select({
        memberCount: sql<number>`count(*) filter (where ${workspaceMembers.role} != 'guest')::int`,
        guestCount: sql<number>`count(*) filter (where ${workspaceMembers.role} = 'guest')::int`,
        projectCount: sql<number>`(${projectCount})::int`,
      })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.tenantId, tenantId),
          eq(workspaceMembers.status, 'active'),
          isNull(workspaceMembers.deletedAt),
        ),
      );

    return {
      memberCount: row?.memberCount ?? 0,
      guestCount: row?.guestCount ?? 0,
      projectCount: row?.projectCount ?? 0,
    };
  }

  /**
   * The payer (workspace `owner`) and the billing contacts (`admin`s) in one query.
   *
   * Membership filter is `role` + `deleted_at IS NULL` with **no** `status` predicate,
   * matching `SubscriptionOverviewService.fetchPayers` — an `invited` owner has to resolve to
   * the same person in the list and on this page. (The counts above do filter on
   * `status='active'`: "how many seats are in use" is a different question from "who is
   * accountable for the bill".)
   *
   * Ordered by membership `created_at`, then `id`: longest-standing first. The `admin` cap is
   * meaningless without an order — an arbitrary ten of twenty admins would otherwise be a
   * different ten on every request, and the earliest owner is the one the list's `DISTINCT ON`
   * picks too. The cap is applied here rather than as a SQL `LIMIT` because both roles come
   * back in one result set, where a `LIMIT` could truncate the owner away; owner+admin
   * memberships are a small, privileged set, so the fetch is bounded in practice.
   */
  private async fetchBillingPeople(
    tenantId: string,
  ): Promise<{ payer: OrganizationBillingPerson | null; billingContacts: OrganizationBillingPerson[] }> {
    const rows: RawPersonRow[] = await this.db
      .select({
        role: workspaceMembers.role,
        userId: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        lastSeenAt: users.lastSeenAt,
        isMicrosoftAccount: sql<boolean>`(${users.msUserId} IS NOT NULL)`,
      })
      .from(workspaceMembers)
      .innerJoin(users, and(eq(users.id, workspaceMembers.userId), isNull(users.deletedAt)))
      .where(
        and(
          eq(workspaceMembers.tenantId, tenantId),
          inArray(workspaceMembers.role, ['owner', 'admin']),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      .orderBy(asc(workspaceMembers.createdAt), asc(workspaceMembers.id));

    const owner = rows.find((person) => person.role === 'owner');

    return {
      payer: owner ? toPerson(owner) : null,
      billingContacts: rows
        .filter((person) => person.role === 'admin')
        .slice(0, MAX_BILLING_CONTACTS)
        .map(toPerson),
    };
  }

  /**
   * Invoice money, grouped by `currency` and summed in SQL. There is no cross-currency total
   * in the response and none is computed here — a EUR balance and a USD balance are different
   * facts about the same organization, and adding them produces a number that means nothing.
   */
  private async fetchPaymentsByCurrency(tenantId: string): Promise<OrganizationPaymentsByCurrency[]> {
    // `::bigint`, never `::int` — see MAX_SAFE_AMOUNT_CENTS. The driver hands an int8 back as a
    // string, so both money columns are typed `string` here and converted once, below.
    const rows = await this.db
      .select({
        currency: invoices.currency,
        // Clamped at 0 like `outstandingCents`: neither column carries a CHECK constraint, and
        // rows arrive from Stripe webhooks and manual back-fills alike, so a negative
        // `amount_paid` is reachable. "Lifetime collected: -$50" is not a number to show anyone.
        lifetimeCollectedCents: sql<string>`LEAST(GREATEST(COALESCE(SUM(${invoices.amountPaid}), 0), 0), ${MAX_SAFE_AMOUNT_CENTS})::bigint`,
        // `GREATEST(..., 0)` because a Stripe credit note or an overpayment can leave
        // `amount_paid > amount_due`, which would otherwise report a *negative* balance owed.
        //
        // The clamp is applied to the **sum**, exactly as STORY-030 specifies — not per
        // invoice. So one overpaid open invoice does offset another open invoice's genuine
        // outstanding balance within the same currency. That is the specified behaviour (it
        // matches how a customer's balance actually nets out at Stripe), not an oversight.
        //
        // It lives in the query that serves the value, not in a JS mirror: a clamp asserted
        // anywhere other than the SQL Postgres runs is a guarantee the response does not have.
        outstandingCents: sql<string>`LEAST(GREATEST(COALESCE(SUM(${invoices.amountDue} - ${invoices.amountPaid}) FILTER (WHERE ${inArray(invoices.status, [...OUTSTANDING_INVOICE_STATUSES])}), 0), 0), ${MAX_SAFE_AMOUNT_CENTS})::bigint`,
        // `draft` invoices are counted in `invoiceCount` but belong to none of the four status
        // buckets below — they are not yet money owed or collected, so the buckets do not add
        // up to `invoiceCount` and are not meant to.
        invoiceCount: sql<number>`count(*)::int`,
        paidCount: sql<number>`count(*) FILTER (WHERE ${eq(invoices.status, 'paid')})::int`,
        openCount: sql<number>`count(*) FILTER (WHERE ${eq(invoices.status, 'open')})::int`,
        failedCount: sql<number>`count(*) FILTER (WHERE ${eq(invoices.status, 'uncollectible')})::int`,
        voidCount: sql<number>`count(*) FILTER (WHERE ${eq(invoices.status, 'void')})::int`,
      })
      .from(invoices)
      .where(and(eq(invoices.tenantId, tenantId), isNull(invoices.deletedAt)))
      .groupBy(invoices.currency)
      // Deterministic bucket order, so a two-currency organization does not reshuffle its
      // `byCurrency` array between requests.
      .orderBy(asc(invoices.currency));

    return rows.map((row) => ({
      ...row,
      lifetimeCollectedCents: Number(row.lifetimeCollectedCents),
      outstandingCents: Number(row.outstandingCents),
    }));
  }

  /**
   * The three cross-currency **non-money** facts about the invoice history, in one aggregate
   * query: when money last arrived, what the newest invoice's status is, and whether this
   * organization has ever paid anything at all. An aggregate with no `GROUP BY` always returns
   * exactly one row, so an organization with no invoices yields nulls/`false` rather than
   * nothing.
   */
  private async fetchInvoiceScalars(tenantId: string): Promise<{
    lastPaymentAt: Date | null;
    lastInvoiceStatus: InvoiceStatusValue | null;
    hasEverPaid: boolean;
  }> {
    const [row] = await this.db
      .select({
        // Drizzle's `max`, not a `sql<Date>` template: the node-postgres driver turns off
        // pg's own timestamp parsing and decodes timestamps through the *column's* mapper
        // instead, which a raw template expression has none of. `sql<Date>` would therefore
        // be a compile-time lie and this field would reach the client as Postgres's own
        // `2026-01-01 10:00:00+00` text while every other timestamp on the response is
        // ISO-8601. `max(column)` carries the column's decoder onto the aggregate.
        lastPaymentAt: max(invoices.paidAt),
        // Newest invoice's status, with `id` breaking a `created_at` tie the same way the
        // invoice list does — the two must not name different invoices as "the latest".
        lastInvoiceStatus: sql<InvoiceStatusValue | null>`(ARRAY_AGG(${invoices.status}::text ORDER BY ${invoices.createdAt} DESC, ${invoices.id} DESC))[1]`,
        // `status = 'paid' OR amount_paid > 0`: a fully-discounted invoice settles at `paid`
        // for 0 cents, and a partial payment never reaches `paid` — both mean this
        // organization has transacted, which is what the flag is asked for.
        hasEverPaid: sql<boolean>`(count(*) FILTER (WHERE ${invoices.status} = 'paid' OR ${invoices.amountPaid} > 0) > 0)`,
      })
      .from(invoices)
      .where(and(eq(invoices.tenantId, tenantId), isNull(invoices.deletedAt)));

    return {
      lastPaymentAt: row?.lastPaymentAt ?? null,
      lastInvoiceStatus: row?.lastInvoiceStatus ?? null,
      hasEverPaid: row?.hasEverPaid ?? false,
    };
  }

  /**
   * The card on file — the epic's only live Stripe read, and the one thing on this page that
   * depends on a third party being reachable. Every failure mode degrades to
   * `card: null, cardUnavailable: true` with a warning logged, and a `200`:
   *
   * - **No customer id** — nothing to look up, and no Stripe call is made. Reported as
   *   `cardUnavailable: false`: "this organization has no card" is knowledge, not a
   *   degraded read.
   * - **No usable key** — an unconfigured environment still holds a `sk_test_dummy` client
   *   (see `BillingModule`), so the call would fail authentication after a full round trip.
   *   Detected up front and treated exactly like a failure.
   * - **Anything Stripe throws** — network, timeout, auth, deleted customer.
   * - **Stripe not answering** — see `STRIPE_CARD_READ_TIMEOUT_MS`.
   */
  private async fetchDefaultCard(
    customerId: string | null,
    tenantId: string,
  ): Promise<{ card: OrganizationBillingCard | null; cardUnavailable: boolean }> {
    if (!customerId) return { card: null, cardUnavailable: false };

    if (!isStripeConfigured(this.stripeSecretKey())) {
      this.logger.warn({ tenantId }, 'Stripe is not configured — back-office card read skipped');
      return { card: null, cardUnavailable: true };
    }

    try {
      const card = await this.withCardReadDeadline(this.stripeService.getDefaultCard(customerId));
      return { card, cardUnavailable: false };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn({ err, tenantId, customerId }, 'Stripe card read failed for back-office organization detail');
      return { card: null, cardUnavailable: true };
    }
  }

  /**
   * Bounds the card read, because a try/catch converts a Stripe *error* into a `200` but does
   * nothing about Stripe simply not answering. `BillingModule` constructs the SDK client with no
   * `timeout`, so the installed defaults apply — 80s per request with two network retries — and
   * `getDefaultCard` issues up to three sequential calls (subscription, customer, payment
   * methods). A blackholed Stripe would therefore hold
   * this page for minutes: the card shares a `Promise.all` with every database leg, so nothing
   * else can render until it settles.
   *
   * `Promise.race` does not cancel the in-flight request; it bounds how long the operator waits.
   * The abandoned promise is given a no-op rejection handler so a later failure cannot surface as
   * an unhandled rejection.
   */
  private withCardReadDeadline<T>(pending: Promise<T>): Promise<T> {
    pending.catch(() => undefined);

    return Promise.race([
      pending,
      new Promise<never>((_resolve, reject) =>
        setTimeout(
          () => reject(new Error(`Stripe card read exceeded ${STRIPE_CARD_READ_TIMEOUT_MS}ms`)),
          STRIPE_CARD_READ_TIMEOUT_MS,
        ).unref(),
      ),
    ]);
  }

  /**
   * When the subscription is next expected to bill. A canceled subscription, or one flagged
   * `cancel_at_period_end`, has no next renewal — `current_period_end` is when it *stops*, and
   * showing that as a renewal date would tell an operator the exact opposite of the truth.
   */
  private resolveNextRenewalAt(row: RawOrganizationRow): Date | null {
    if (row.subscriptionStatus === null || row.subscriptionStatus === 'canceled') return null;
    return row.cancelAtPeriodEnd ? null : row.currentPeriodEnd;
  }

  private async countInvoices(where: SQL | undefined): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(invoices)
      .where(where);
    return row?.count ?? 0;
  }

  /** `undefined` when unset — `isStripeConfigured`/`isStripeTestMode` both handle that. */
  private stripeSecretKey(): string | undefined {
    return this.config.get<string>('STRIPE_SECRET_KEY');
  }
}

/** Drops the `role` discriminator once a row has been assigned to payer or contacts. */
function toPerson(row: RawPersonRow): OrganizationBillingPerson {
  return {
    userId: row.userId,
    displayName: row.displayName,
    email: row.email,
    avatarUrl: row.avatarUrl,
    lastSeenAt: row.lastSeenAt,
    isMicrosoftAccount: row.isMicrosoftAccount,
  };
}
