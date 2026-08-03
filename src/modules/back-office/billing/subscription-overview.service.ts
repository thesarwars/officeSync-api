import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, exists, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { createPaginatedResponse } from '../../../common/dto/pagination.dto';
import type { PaginatedResponse } from '../../../common/dto/pagination.dto';
import { tenants, tenantStatusEnum } from '../../tenant/schema/tenant.schema';
import { planIntervalEnum, plans, subscriptionStatusEnum, subscriptions } from '../../billing/schema/billing.schema';
import { users } from '../../user/schema/user.schema';
import { workspaceMembers } from '../../workspace/schema/workspace-member.schema';
import type {
  ListSubscriptionsDto,
  SubscriptionOverviewFilters,
  SubscriptionOverviewStatus,
} from './dto/list-subscriptions.dto';

/** Real `subscription_status` values — excludes the synthetic `'none'` (no `subscriptions` row). */
type SubscriptionStatusValue = (typeof subscriptionStatusEnum.enumValues)[number];
type TenantStatusValue = (typeof tenantStatusEnum.enumValues)[number];
type PlanIntervalValue = (typeof planIntervalEnum.enumValues)[number];

const isRealStatus = (status: SubscriptionOverviewStatus): status is SubscriptionStatusValue => status !== 'none';

/**
 * Synthetic plan identity for a tenant with no `subscriptions` row (STORY-029). These mirror
 * the seeded `free` plan's `code`/`name` (see `scripts/seed-plans.ts`) as literal constants
 * rather than querying it: this is a reporting read, not entitlement enforcement (that stays
 * `EntitlementsService`'s job, per EPIC-06's technical notes), and must never depend on the
 * `free` plan row existing in a given environment.
 *
 * Exported so `OrganizationBillingService` (STORY-030) shows the same identity on the detail
 * page as the list shows in its row — one workspace cannot be `free`/`Free` in one place and
 * something else in the other.
 */
export const FREE_PLAN_CODE = 'free';
export const FREE_PLAN_NAME = 'Free';
/** Currency shown for a tenant with no plan to read a currency from. */
const DEFAULT_CURRENCY = 'USD';

/** Escapes `%`, `_`, and the escape character itself so a `q` term matches literally under `ILIKE`. */
export function escapeLikeTerm(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * A safely single-quoted SQL string literal — for embedding a **trusted, compile-time**
 * constant (never user input) directly as SQL text rather than as a bound parameter.
 *
 * Needed for `getSummary`'s `byPlan` grouping: Postgres's GROUP BY functional-dependency
 * check requires the SELECT list expression to be *syntactically identical* to a GROUP BY
 * expression, and two separate `${...}` parameter interpolations of the same JS value
 * compile to two different bound parameters (e.g. `$1` in the SELECT list, `$3` in GROUP
 * BY) even though both carry the same value — Postgres then rejects the query with
 * `column "plans.code" must appear in the GROUP BY clause`. Inlining the constant as raw
 * SQL text makes the two expressions byte-identical, exactly like the `byStatus` query's
 * already-working inline `'none'` literal just below.
 */
function sqlStringLiteral(value: string): SQL {
  return sql.raw(`'${value.replace(/'/g, "''")}'`);
}

/** Inputs to {@link computeNormalizedMonthlyAmountCents} — the JS mirror of `normalizedMonthlyAmountSql()`. */
export interface NormalizedMonthlyAmountInput {
  /** `false` for a Free/no-subscription tenant — always yields `0` regardless of the other fields. */
  hasSubscription: boolean;
  interval: PlanIntervalValue | null;
  priceAmount: number | null;
  priceAmountYearly: number | null;
  discountPercent: number | null;
}

/** Coerces to a finite, non-negative number; anything else (including `NaN`/`Infinity`/`null`/negatives) becomes `0`. */
function toFiniteNonNegative(value: number | null): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * ⚠️ **Test-only mirror. No request path calls this.** The value served on every row, the
 * `normalizedMonthlyAmountCents` sort, and the currency-grouped summary sum all come from
 * `normalizedMonthlyAmountSql()`, which Postgres evaluates per row. Keeping this function is a
 * deliberate trade — it buys fast, deterministic coverage of the arithmetic contract — but it
 * means a guarantee asserted here is **not** thereby asserted about anything that ships. Any
 * clamp or branch added here must be added to the SQL as well, and covered in
 * `test/integration/backoffice-billing-lists.int-spec.ts` against real Postgres.
 *
 * Pure JS mirror of the SQL built by `normalizedMonthlyAmountSql()` below. Extracted so the
 * arithmetic contract itself — the yearly/monthly branch, `round(yearly / 12)`, discount
 * application, the Free/no-subscription zero case — has fast, deterministic unit-test coverage
 * instead of relying on an integration test against a real Postgres instance for every rounding
 * edge case. `normalizedMonthlyAmountSql()` is what Postgres actually executes (it has to run
 * per-row across the whole `tenants` population for sorting/summing, which this function can't
 * do), so the two are necessarily separate implementations of the same formula — keep them in
 * sync by inspection if either changes.
 *
 * Defensively sanitizes its inputs (non-finite/negative numbers coerce to `0`, `discountPercent`
 * clamps to `[0, 100]`) so it can never return `NaN`, `Infinity`, or a negative number even when
 * handed out-of-range data.
 */
export function computeNormalizedMonthlyAmountCents(input: NormalizedMonthlyAmountInput): number {
  if (!input.hasSubscription) return 0;

  const priceAmount = toFiniteNonNegative(input.priceAmount);
  const priceAmountYearly = input.priceAmountYearly === null ? null : toFiniteNonNegative(input.priceAmountYearly);

  const monthlyBase =
    input.interval === 'year' && priceAmountYearly !== null ? Math.round(priceAmountYearly / 12) : priceAmount;

  const discountPercent = Math.min(100, toFiniteNonNegative(input.discountPercent));
  const discounted = monthlyBase * (1 - discountPercent / 100);

  return Math.max(0, Math.round(discounted));
}

/** One row of `GET /back-office/billing/subscriptions` (STORY-029). */
export interface SubscriptionOverviewRow {
  tenantId: string;
  workspaceName: string;
  tenantStatus: TenantStatusValue;
  planCode: string;
  planName: string;
  subscriptionStatus: SubscriptionOverviewStatus;
  interval: PlanIntervalValue | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /**
   * Plan-price-derived list price expressed per month, in cents: `priceAmount` for a monthly
   * plan, `round(priceAmountYearly / 12)` for a yearly plan, with `discountPercent` applied on
   * top when set. This is a **list price**, not invoiced revenue — it never reads `invoices` —
   * and is `0` for Free / no subscription. Real revenue is the future analytics epic.
   */
  normalizedMonthlyAmountCents: number;
  currency: string;
  hasLimitsOverride: boolean;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  memberCount: number;
  guestCount: number;
  payerEmail: string | null;
  payerName: string | null;
  createdAt: Date;
}

export interface SubscriptionOverviewStatusCount {
  status: SubscriptionOverviewStatus;
  count: number;
}

export interface SubscriptionOverviewPlanCount {
  planCode: string;
  planName: string;
  count: number;
}

/** Grouped by `currency` — money is never summed across currencies (EPIC-06). */
export interface SubscriptionOverviewCurrencyAmount {
  currency: string;
  amountCents: number;
  organizations: number;
}

/** `GET /back-office/billing/subscriptions/summary` (STORY-029). */
export interface SubscriptionOverviewSummary {
  totalOrganizations: number;
  byStatus: SubscriptionOverviewStatusCount[];
  byPlan: SubscriptionOverviewPlanCount[];
  normalizedMonthlyByCurrency: SubscriptionOverviewCurrencyAmount[];
  payingOrganizations: number;
  atRiskOrganizations: number;
  cancelingAtPeriodEnd: number;
}

/** Sort allow-list (STORY-029) — an unrecognized `sortBy` falls back to `createdAt desc`. */
const SORTABLE_FIELDS = [
  'createdAt',
  'workspaceName',
  'subscriptionStatus',
  'currentPeriodEnd',
  'normalizedMonthlyAmountCents',
  'memberCount',
] as const;
type SortableField = (typeof SORTABLE_FIELDS)[number];

function isSortableField(value: string | undefined): value is SortableField {
  return (SORTABLE_FIELDS as readonly string[]).includes(value ?? '');
}

/** The raw shape returned by the joined `tenants`/`subscriptions`/`plans` select. */
interface RawOverviewRow {
  tenantId: string;
  workspaceName: string;
  tenantStatus: TenantStatusValue;
  tenantCreatedAt: Date;
  subscriptionStatus: SubscriptionStatusValue | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  hasLimitsOverride: boolean;
  planCode: string | null;
  planName: string | null;
  planInterval: PlanIntervalValue | null;
  planCurrency: string | null;
  normalizedMonthlyAmountCents: number;
}

/**
 * SubscriptionOverviewService (EPIC-06, STORY-029)
 *
 * Cross-tenant, read-only projection of every organization's billing state — including
 * Free/no-subscription workspaces, which an inner join would silently hide. Driven from
 * `tenants`, never from `subscriptions`: see the base query in `listSubscriptions`.
 *
 * Not a source of truth for enforcement — `EntitlementsService` stays that. This is a
 * reporting read for `/back-office/billing/subscriptions[/summary]`.
 */
@Injectable()
export class SubscriptionOverviewService {
  constructor(@Inject(DRIZZLE_CLIENT) private readonly db: Database) {}

  /**
   * `tenants LEFT JOIN subscriptions LEFT JOIN plans`, filtered per `filters`. Reused,
   * unmodified, by both `listSubscriptions` (plus pagination/sort) and `getSummary` (grouped
   * aggregates over the same population) so the two always agree — STORY-029's acceptance
   * criteria requires `summary.totalOrganizations === list.meta.total` under the same filters.
   */
  async listSubscriptions(dto: ListSubscriptionsDto): Promise<PaginatedResponse<SubscriptionOverviewRow>> {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 10;
    const offset = (page - 1) * limit;

    const where = this.buildWhereConditions(dto);
    const normalizedMonthlyAmount = this.normalizedMonthlyAmountSql();

    const [total, rows] = await Promise.all([
      this.countTenants(where),
      this.db
        .select({
          tenantId: tenants.id,
          workspaceName: tenants.name,
          tenantStatus: tenants.status,
          tenantCreatedAt: tenants.createdAt,
          subscriptionStatus: subscriptions.status,
          currentPeriodStart: subscriptions.currentPeriodStart,
          currentPeriodEnd: subscriptions.currentPeriodEnd,
          cancelAtPeriodEnd: subscriptions.cancelAtPeriodEnd,
          stripeCustomerId: subscriptions.stripeCustomerId,
          stripeSubscriptionId: subscriptions.stripeSubscriptionId,
          hasLimitsOverride: sql<boolean>`(${subscriptions.limitsOverride} IS NOT NULL)`,
          planCode: plans.code,
          planName: plans.name,
          planInterval: plans.interval,
          planCurrency: plans.currency,
          normalizedMonthlyAmountCents: normalizedMonthlyAmount,
        })
        .from(tenants)
        .leftJoin(subscriptions, this.subscriptionsJoinCondition())
        .leftJoin(plans, this.plansJoinCondition())
        .where(where)
        .orderBy(this.resolveSort(dto.sortBy, dto.sortOrder, normalizedMonthlyAmount), asc(tenants.id))
        .limit(limit)
        .offset(offset),
    ]);

    // Batched, keyed on this page's tenant ids — one query per derived set, never per row
    // (STORY-029: "no N+1"). A page of N rows costs exactly 4 queries total: the count above,
    // the list above, and these two.
    const tenantIds = rows.map((row) => row.tenantId);
    const [memberCounts, payers] = await Promise.all([this.fetchMemberCounts(tenantIds), this.fetchPayers(tenantIds)]);

    const data = rows.map((row) => this.mapRow(row, memberCounts.get(row.tenantId), payers.get(row.tenantId)));

    return createPaginatedResponse(data, total, page, limit);
  }

  /** Grouped aggregates over the whole filtered population — never a reduce over one page. */
  async getSummary(filters: SubscriptionOverviewFilters): Promise<SubscriptionOverviewSummary> {
    const where = this.buildWhereConditions(filters);
    const normalizedMonthlyAmount = this.normalizedMonthlyAmountSql();
    const freePlanCode = sqlStringLiteral(FREE_PLAN_CODE);
    const freePlanName = sqlStringLiteral(FREE_PLAN_NAME);

    const [counterRows, byStatus, byPlan, byCurrency] = await Promise.all([
      this.db
        .select({
          totalOrganizations: sql<number>`count(*)::int`,
          payingOrganizations: sql<number>`count(*) filter (where ${inArray(subscriptions.status, ['active', 'past_due', 'suspended'])})::int`,
          atRiskOrganizations: sql<number>`count(*) filter (where ${inArray(subscriptions.status, ['past_due', 'suspended'])})::int`,
          cancelingAtPeriodEnd: sql<number>`count(*) filter (where ${eq(subscriptions.cancelAtPeriodEnd, true)})::int`,
        })
        .from(tenants)
        .leftJoin(subscriptions, this.subscriptionsJoinCondition())
        .leftJoin(plans, this.plansJoinCondition())
        .where(where),

      this.db
        .select({
          status: sql<SubscriptionOverviewStatus>`COALESCE(${subscriptions.status}::text, 'none')`,
          count: sql<number>`count(*)::int`,
        })
        .from(tenants)
        .leftJoin(subscriptions, this.subscriptionsJoinCondition())
        .leftJoin(plans, this.plansJoinCondition())
        .where(where)
        .groupBy(sql`COALESCE(${subscriptions.status}::text, 'none')`),

      this.db
        .select({
          planCode: sql<string>`COALESCE(${plans.code}, ${freePlanCode})`,
          planName: sql<string>`COALESCE(${plans.name}, ${freePlanName})`,
          count: sql<number>`count(*)::int`,
        })
        .from(tenants)
        .leftJoin(subscriptions, this.subscriptionsJoinCondition())
        .leftJoin(plans, this.plansJoinCondition())
        .where(where)
        .groupBy(sql`COALESCE(${plans.code}, ${freePlanCode})`, sql`COALESCE(${plans.name}, ${freePlanName})`),

      // Only organizations with an actual subscription+plan carry a currency; Free/no-subscription
      // tenants contribute `0` to no bucket rather than inventing a currency for them. Never a
      // blended cross-currency total (EPIC-06).
      this.db
        .select({
          currency: plans.currency,
          // `::bigint`, not `::int`: this sums one bucket's normalized monthly list price across
          // *every* matching organization, so unlike the per-row amount it is unbounded by the
          // int4 range. `SUM(integer)` is already `bigint` in Postgres; casting it back down
          // raises `22003 integer out of range` at ~$21.4M/month in USD — and far less in a
          // zero-decimal currency — which would 500 the whole summary rather than return a wrong
          // number. Clamped to the largest exactly-representable JS integer because that is what
          // it is serialized as. The driver returns int8 as a string, hence the conversion below.
          amountCents: sql<string>`LEAST(COALESCE(SUM(${normalizedMonthlyAmount}), 0), ${Number.MAX_SAFE_INTEGER})::bigint`,
          organizations: sql<number>`count(*)::int`,
        })
        .from(tenants)
        .leftJoin(subscriptions, this.subscriptionsJoinCondition())
        .leftJoin(plans, this.plansJoinCondition())
        .where(and(where, isNotNull(subscriptions.id)))
        .groupBy(plans.currency),
    ]);

    const counters = counterRows[0];

    return {
      totalOrganizations: counters?.totalOrganizations ?? 0,
      byStatus,
      byPlan,
      normalizedMonthlyByCurrency: byCurrency.map((row) => ({
        currency: row.currency ?? DEFAULT_CURRENCY,
        // `bigint` arrives as a string from the driver — see the cast in the query above.
        amountCents: Number(row.amountCents),
        organizations: row.organizations,
      })),
      payingOrganizations: counters?.payingOrganizations ?? 0,
      atRiskOrganizations: counters?.atRiskOrganizations ?? 0,
      cancelingAtPeriodEnd: counters?.cancelingAtPeriodEnd ?? 0,
    };
  }

  /**
   * `status='none'` -> `subscriptions.id IS NULL`; any other (already-validated, see
   * `ListSubscriptionsDto`) value filters `subscriptions.status` directly. `planCode` matches
   * `COALESCE(plans.code, 'free')` so `planCode=free` also reaches no-subscription tenants,
   * mirroring the row-level display convention. `q` is escaped before it reaches `ILIKE`.
   */
  private buildWhereConditions(filters: SubscriptionOverviewFilters) {
    const conditions: (SQL | undefined)[] = [];

    if (!filters.includeDeleted) {
      conditions.push(isNull(tenants.deletedAt));
    }

    if (filters.status === 'none') {
      conditions.push(isNull(subscriptions.id));
    } else if (filters.status && isRealStatus(filters.status)) {
      conditions.push(eq(subscriptions.status, filters.status));
    }

    if (filters.planCode) {
      conditions.push(eq(sql<string>`COALESCE(${plans.code}, ${FREE_PLAN_CODE})`, filters.planCode));
    }

    const term = filters.q?.trim();
    if (term) {
      const pattern = `%${escapeLikeTerm(term)}%`;
      // Correlated: EXISTS an active owner membership whose user's email matches.
      const payerEmailMatch = this.db
        .select({ one: sql`1` })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(
          and(
            eq(workspaceMembers.tenantId, tenants.id),
            eq(workspaceMembers.role, 'owner'),
            isNull(workspaceMembers.deletedAt),
            ilike(users.email, pattern),
          ),
        );

      conditions.push(
        or(
          ilike(tenants.name, pattern),
          ilike(subscriptions.stripeCustomerId, pattern),
          ilike(subscriptions.stripeSubscriptionId, pattern),
          exists(payerEmailMatch),
        ),
      );
    }

    return and(...conditions);
  }

  private subscriptionsJoinCondition() {
    return and(eq(subscriptions.tenantId, tenants.id), isNull(subscriptions.deletedAt));
  }

  private plansJoinCondition() {
    return eq(plans.id, subscriptions.planId);
  }

  private async countTenants(where: SQL | undefined): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(tenants)
      .leftJoin(subscriptions, this.subscriptionsJoinCondition())
      .leftJoin(plans, this.plansJoinCondition())
      .where(where);
    return row?.count ?? 0;
  }

  /**
   * `priceAmount` for monthly, `round(priceAmountYearly / 12)` for yearly, `discountPercent`
   * applied on top when set, `0` when there is no subscription. Computed once in SQL and reused
   * for the selected column, the `normalizedMonthlyAmountCents` sort, and the currency-grouped
   * summary sum, so the three can never drift from each other. See
   * {@link computeNormalizedMonthlyAmountCents} for a pure, unit-testable JS mirror of this
   * exact formula.
   */
  private normalizedMonthlyAmountSql() {
    // The clamps are load-bearing, not defensive noise. `plans.discount_percent` and
    // `plans.price_amount` carry **no CHECK constraint** (verified against the live schema),
    // and plans are edited directly in the database this phase (KAD-05) — so a mistyped
    // `discount_percent` of 150 is a plausible operator error, not a theoretical one. Without
    // LEAST/GREATEST that yields `1 - 1.5 = -0.5`, i.e. a **negative list price** on the row
    // and a negative contribution to the currency-grouped summary sum.
    //
    // `computeNormalizedMonthlyAmountCents` above already clamped, but it is a test-only
    // mirror — this expression is what Postgres actually runs, so the guarantee has to live
    // here too or the unit tests are proving a property the served value does not have.
    return sql<number>`GREATEST(0, ROUND(
      (CASE
        WHEN ${subscriptions.id} IS NULL THEN 0::numeric
        WHEN ${plans.interval} = 'year' AND ${plans.priceAmountYearly} IS NOT NULL
          THEN ROUND(GREATEST(${plans.priceAmountYearly}, 0)::numeric / 12)
        ELSE GREATEST(${plans.priceAmount}, 0)::numeric
      END) * (1 - LEAST(100, GREATEST(COALESCE(${plans.discountPercent}, 0), 0))::numeric / 100.0)
    )::int)`;
  }

  /**
   * Non-guest active member count for one tenant, as a correlated scalar subquery. Used only
   * for `ORDER BY memberCount` — the sort has to run over the whole filtered population before
   * pagination cuts it down to a page, so it cannot wait for the page's batched count query
   * below. The displayed `memberCount` on each row still comes from `fetchMemberCounts`.
   */
  private memberCountSortSql() {
    const subquery = this.db
      .select({ count: sql<number>`count(*) filter (where ${workspaceMembers.role} != 'guest')::int` })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.tenantId, tenants.id),
          eq(workspaceMembers.status, 'active'),
          isNull(workspaceMembers.deletedAt),
        ),
      );
    return sql<number>`(${subquery})`;
  }

  private resolveSort(
    sortBy: string | undefined,
    sortOrder: 'asc' | 'desc' | undefined,
    normalizedMonthlyAmount: SQL<number>,
  ): SQL {
    const direction = sortOrder === 'asc' ? asc : desc;
    const field: SortableField = isSortableField(sortBy) ? sortBy : 'createdAt';

    switch (field) {
      case 'workspaceName':
        return direction(tenants.name);
      case 'subscriptionStatus':
        return direction(subscriptions.status);
      case 'currentPeriodEnd':
        return direction(subscriptions.currentPeriodEnd);
      case 'normalizedMonthlyAmountCents':
        return direction(normalizedMonthlyAmount);
      case 'memberCount':
        return direction(this.memberCountSortSql());
      case 'createdAt':
      default:
        return direction(tenants.createdAt);
    }
  }

  /** One batched query for the whole page, keyed by `tenantId IN (...)` — never per row. */
  private async fetchMemberCounts(
    tenantIds: string[],
  ): Promise<Map<string, { memberCount: number; guestCount: number }>> {
    if (tenantIds.length === 0) return new Map();

    const rows = await this.db
      .select({
        tenantId: workspaceMembers.tenantId,
        memberCount: sql<number>`count(*) filter (where ${workspaceMembers.role} != 'guest')::int`,
        guestCount: sql<number>`count(*) filter (where ${workspaceMembers.role} = 'guest')::int`,
      })
      .from(workspaceMembers)
      .where(
        and(
          inArray(workspaceMembers.tenantId, tenantIds),
          eq(workspaceMembers.status, 'active'),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      .groupBy(workspaceMembers.tenantId);

    return new Map(rows.map((row) => [row.tenantId, { memberCount: row.memberCount, guestCount: row.guestCount }]));
  }

  /**
   * One batched query for the whole page, keyed by `tenantId IN (...)`. `DISTINCT ON` picks the
   * earliest-created active `owner` membership per tenant, in the (rare/never-should-happen but
   * not DB-enforced) case a tenant has more than one.
   */
  private async fetchPayers(tenantIds: string[]): Promise<Map<string, { payerEmail: string; payerName: string }>> {
    if (tenantIds.length === 0) return new Map();

    const rows = await this.db
      .selectDistinctOn([workspaceMembers.tenantId], {
        tenantId: workspaceMembers.tenantId,
        payerEmail: users.email,
        payerName: users.displayName,
      })
      .from(workspaceMembers)
      .innerJoin(users, and(eq(users.id, workspaceMembers.userId), isNull(users.deletedAt)))
      .where(
        and(
          inArray(workspaceMembers.tenantId, tenantIds),
          eq(workspaceMembers.role, 'owner'),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      // `id` is a real tiebreaker, not decoration. A tenant can hold more than one `owner`
      // membership (`workspace_members_one_owner_per_user` is unique on `user_id`, not on
      // `tenant_id`), and `scripts/backfill-workspace-members.ts` inserts every membership in one
      // statement, so backfilled rows share a `created_at` to the microsecond. Without this,
      // `DISTINCT ON` picks an arbitrary one of them — and `OrganizationBillingService`, which
      // orders by `(created_at, id)`, would name a different person as the payer for the same
      // workspace on the detail page.
      .orderBy(asc(workspaceMembers.tenantId), asc(workspaceMembers.createdAt), asc(workspaceMembers.id));

    return new Map(rows.map((row) => [row.tenantId, { payerEmail: row.payerEmail, payerName: row.payerName }]));
  }

  private mapRow(
    row: RawOverviewRow,
    counts: { memberCount: number; guestCount: number } | undefined,
    payer: { payerEmail: string; payerName: string } | undefined,
  ): SubscriptionOverviewRow {
    return {
      tenantId: row.tenantId,
      workspaceName: row.workspaceName,
      tenantStatus: row.tenantStatus,
      planCode: row.planCode ?? FREE_PLAN_CODE,
      planName: row.planName ?? FREE_PLAN_NAME,
      subscriptionStatus: row.subscriptionStatus ?? 'none',
      interval: row.planInterval ?? null,
      currentPeriodStart: row.currentPeriodStart,
      currentPeriodEnd: row.currentPeriodEnd,
      cancelAtPeriodEnd: row.cancelAtPeriodEnd ?? false,
      normalizedMonthlyAmountCents: row.normalizedMonthlyAmountCents,
      currency: row.planCurrency ?? DEFAULT_CURRENCY,
      hasLimitsOverride: row.hasLimitsOverride,
      stripeCustomerId: row.stripeCustomerId,
      stripeSubscriptionId: row.stripeSubscriptionId,
      memberCount: counts?.memberCount ?? 0,
      guestCount: counts?.guestCount ?? 0,
      payerEmail: payer?.payerEmail ?? null,
      payerName: payer?.payerName ?? null,
      createdAt: row.tenantCreatedAt,
    };
  }
}
