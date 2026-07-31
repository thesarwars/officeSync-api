import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { Logger } from 'nestjs-pino';

import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { LIST_SAFETY_CEILING } from '../../../common/constants/list-limits';
import { parseRangeBound } from '../../../common/validators/parsable-date.validator';
import { createPaginatedResponse } from '../../../common/dto/pagination.dto';
import type { PaginatedResponse } from '../../../common/dto/pagination.dto';
import { billingHistory, plans } from '../../billing/schema/billing.schema';
import {
  buildPlanPriceMap,
  candidateEventTypesForKinds,
  coerceEventPayload,
  mapEventToActivity,
} from './activity-mapper';
import type { ActivityItem, ActivityKind, ActivitySourceRow, PlanPriceMap } from './activity-mapper';
import { OrganizationBillingService } from './organization-billing.service';
import type { ListActivityDto } from './dto/list-activity.dto';

/** The `billing_history` projection every path below selects — payload included, raw. */
const ACTIVITY_COLUMNS = {
  id: billingHistory.id,
  occurredAt: billingHistory.occurredAt,
  eventType: billingHistory.eventType,
  stripeEventId: billingHistory.stripeEventId,
  payload: billingHistory.payload,
} as const;

/**
 * A row of {@link ACTIVITY_COLUMNS}. `payload` is `unknown` rather than the column's declared
 * `Record<string, any>`: that declaration is a compile-time cast the `text` column does not
 * honor, and the runtime value is the JSON string the webhook wrote.
 */
interface ActivityQueryRow {
  id: string;
  occurredAt: Date;
  eventType: string;
  stripeEventId: string | null;
  payload: unknown;
}

/**
 * `PaginatedResponse` plus `meta.truncated` (STORY-031).
 *
 * The `kind`-filtered path can only see a bounded window of history, so `total` there is a
 * lower bound rather than a count. Without this flag the response has no way to say so, and
 * `hasNextPage: false` reads as "nothing more" about rows that were never scanned. Always
 * present — `false` on the unfiltered path, which paginates in SQL and cannot truncate.
 */
export interface ActivityListResponse {
  data: ActivityItem[];
  meta: PaginatedResponse<ActivityItem>['meta'] & { truncated: boolean };
}

/**
 * SubscriptionActivityService (EPIC-06, STORY-031)
 *
 * One organization's `billing_history` rows, projected into a readable subscription story:
 * signed up → upgraded → renewed → payment failed → went `past_due` → recovered → canceled.
 * A **projection over existing rows** — no `subscription_events` table, no backfill (see the
 * note on {@link listFilteredByKind}).
 *
 * Two things shape every method here:
 *
 * 1. `billing_history.payload` is a `text` column carrying the whole Stripe event as a JSON
 *    string, and its `$type<Record<string, any>>()` declaration is not honored at runtime. It
 *    is parsed inside a `try/catch` ({@link coerceEventPayload}) and narrowed from `unknown`;
 *    the raw string is never assigned onto a response object. An unreadable payload yields a
 *    `kind: 'other'` item and a debug line — never a 500.
 * 2. `kind` is **derived in JS**, not stored. It cannot be filtered or counted in SQL, which
 *    is what makes the unfiltered and the `kind`-filtered paths structurally different — see
 *    {@link listPaginatedInSql} and {@link listFilteredByKind}.
 *
 * Tenant visibility (and therefore the route's 404) is not decided here: it is delegated to
 * `OrganizationBillingService.isOrganizationVisible`, the same resolver the detail page and
 * the invoices tab use, so the three tabs of one page cannot disagree about whether an
 * organization exists.
 */
@Injectable()
export class SubscriptionActivityService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly organizationBillingService: OrganizationBillingService,
    private readonly logger: Logger,
  ) {}

  /**
   * That organization's activity, newest first. `null` when the tenant does not exist (or is
   * soft-deleted and `includeDeleted` was not set) so the controller can 404 — an empty
   * timeline for a mistyped uuid would read as "this organization never did anything".
   */
  async listActivity(tenantId: string, dto: ListActivityDto): Promise<ActivityListResponse | null> {
    const visible = await this.organizationBillingService.isOrganizationVisible(tenantId, {
      includeDeleted: dto.includeDeleted,
    });
    if (!visible) return null;

    const page = dto.page ?? 1;
    const limit = dto.limit ?? 10;
    // Newest first unless asked otherwise. `sortBy` is deliberately ignored — see the DTO.
    const ascending = dto.sortOrder === 'asc';
    const kinds = dto.kind && dto.kind.length > 0 ? dto.kind : null;

    return kinds
      ? this.listFilteredByKind(tenantId, dto, kinds, page, limit, ascending)
      : this.listPaginatedInSql(tenantId, dto, page, limit, ascending);
  }

  /**
   * **The common path.** With no `kind` filter every `billing_history` row is an item, so the
   * feed is one-for-one with the table and can be paginated in SQL exactly as the sibling
   * services do: `meta.total` is a `count(*)` and only the current page's payloads are ever
   * parsed. This is what the story means by "never parse the whole table".
   */
  private async listPaginatedInSql(
    tenantId: string,
    dto: ListActivityDto,
    page: number,
    limit: number,
    ascending: boolean,
  ): Promise<ActivityListResponse> {
    const where = this.buildWhere(tenantId, dto);
    const offset = (page - 1) * limit;

    const [rows, total, planPriceMap] = await Promise.all([
      this.db
        .select(ACTIVITY_COLUMNS)
        .from(billingHistory)
        .where(where)
        .orderBy(...this.orderBy(ascending))
        .limit(limit)
        .offset(offset),
      this.countRows(where),
      this.loadPlanPriceMap(),
    ]);

    return this.withTruncationFlag(
      createPaginatedResponse(this.toItems(rows, planPriceMap, tenantId), total, page, limit),
      false,
    );
  }

  /**
   * **The filtered path**, and the one trade-off in this service worth reading twice.
   *
   * `kind` is derived from the payload, so an item's kind is unknown until it has been parsed.
   * A SQL `LIMIT/OFFSET` here would produce a `meta.total` counting rows the filter then
   * discards — a total that disagrees with `data`, and pages that shrink unpredictably as the
   * reader walks them. So this path does the opposite: it narrows as far as SQL honestly can,
   * then parses, filters and paginates in memory, and reports the true post-filter total.
   *
   * The SQL narrowing is on the indexed `event_type` column
   * ({@link candidateEventTypesForKinds}), which cuts the work without deciding the answer:
   * `plan.changed`, `status.changed`, `renewed`, `cancel_scheduled` and `cancel_reverted` all
   * come out of `customer.subscription.updated`, and only the payload separates them.
   * `other` is the open complement — every unmapped Stripe type, plus every mapped type whose
   * payload turned out to say nothing — so a request including it cannot be narrowed at all
   * and reads the organization's whole (date-filtered) history.
   *
   * The read is capped at `LIST_SAFETY_CEILING`, because a `kind` request that cannot be
   * narrowed (`other` is the open complement of every mapped type) would otherwise read an
   * organization's entire stored history. When the cap truncates, the window is **older
   * history the filter never saw** — so `meta.total` is a lower bound, and `hasNextPage: false`
   * would otherwise assert "nothing more" about a set that was never scanned. A
   * `plan.changed` filter whose only match is older than the window would report
   * `total: 0` — "this organization never changed plan" about one that did.
   *
   * So truncation is reported on the wire as `meta.truncated`, not left to a server log the
   * operator cannot see. `meta.total` and `hasNextPage` stay honest *about the scanned
   * window*, and `truncated` is what says the window is not the whole story. The log line
   * remains, for whoever has to decide about the follow-up below.
   *
   * // FOLLOW-UP (STORY-031, deliberately not built here): if this timeline ever needs to be
   * // queryable or searchable at scale, the answer is a materialized `subscription_events`
   * // table written by the webhook — `kind` becomes a real, indexable column and this whole
   * // branch collapses back into ordinary SQL pagination. That is a schema change plus a
   * // backfill, and out of scope for a projection story; nothing here creates a table or
   * // writes a row.
   */
  private async listFilteredByKind(
    tenantId: string,
    dto: ListActivityDto,
    kinds: ActivityKind[],
    page: number,
    limit: number,
    ascending: boolean,
  ): Promise<ActivityListResponse> {
    const candidateEventTypes = candidateEventTypesForKinds(kinds);
    const where = this.buildWhere(tenantId, dto, candidateEventTypes);

    const [rows, planPriceMap] = await Promise.all([
      this.db
        .select(ACTIVITY_COLUMNS)
        .from(billingHistory)
        .where(where)
        .orderBy(...this.orderBy(ascending))
        // `+ 1`: reading one past the ceiling is how truncation is *detected*. Testing
        // `rows.length === LIST_SAFETY_CEILING` would also fire on a history that is exactly
        // that long and was not truncated at all, reporting a complete result as partial.
        .limit(LIST_SAFETY_CEILING + 1),
      this.loadPlanPriceMap(),
    ]);

    const truncated = rows.length > LIST_SAFETY_CEILING;
    const scanned = truncated ? rows.slice(0, LIST_SAFETY_CEILING) : rows;

    if (truncated) {
      this.logger.warn(
        `Subscription activity hit the ${LIST_SAFETY_CEILING}-row safety ceiling for tenant ${tenantId}; ` +
          `the kind filter saw only that window, so meta.total is a lower bound and meta.truncated is set. ` +
          `Raise LIST_SAFETY_CEILING or narrow the date range.`,
      );
    }

    const requested = new Set<ActivityKind>(kinds);
    // SQL already applied the ordering, and neither `map` nor `filter` disturbs it — so the
    // in-memory slice below is the same page a SQL LIMIT/OFFSET would have produced.
    const matched = this.toItems(scanned, planPriceMap, tenantId).filter((item) => requested.has(item.kind));
    const offset = (page - 1) * limit;

    return this.withTruncationFlag(
      createPaginatedResponse(matched.slice(offset, offset + limit), matched.length, page, limit),
      truncated,
    );
  }

  /**
   * Stamps `meta.truncated` onto a page. Always present, so a client never has to distinguish
   * "not truncated" from "this endpoint forgot to say" — the unfiltered path, which paginates
   * in SQL and can never truncate, reports `false`.
   */
  private withTruncationFlag(response: PaginatedResponse<ActivityItem>, truncated: boolean): ActivityListResponse {
    return { data: response.data, meta: { ...response.meta, truncated } };
  }

  /**
   * Parses each row's payload once and maps it. The parse lives here rather than in the
   * mapper because this is where the logger is: an unreadable payload is a `debug` line (the
   * row is a degraded `kind: 'other'` item, not an error — see STORY-031 AC) and never a throw.
   */
  private toItems(rows: readonly ActivityQueryRow[], planPriceMap: PlanPriceMap, tenantId: string): ActivityItem[] {
    return rows.map((row) => {
      const payload = coerceEventPayload(row.payload);

      if (payload === null && typeof row.payload === 'string' && row.payload.length > 0) {
        this.logger.debug(
          { tenantId, billingHistoryId: row.id, eventType: row.eventType },
          'billing_history.payload was unreadable — activity item degraded to kind=other',
        );
      }

      const source: ActivitySourceRow = {
        id: row.id,
        occurredAt: row.occurredAt,
        eventType: row.eventType,
        stripeEventId: row.stripeEventId,
        payload,
      };

      return mapEventToActivity(source, planPriceMap);
    });
  }

  /**
   * `occurred_at` matches the `billing_history_tenant_occurred_idx` index; `id` is the
   * tiebreaker, following the same direction as the sort key. Without it two events sharing an
   * `occurred_at` — a Stripe webhook batch writes several in the same millisecond — can order
   * differently between the page-1 and page-2 queries, so one row repeats on one page and
   * vanishes from the other (STORY-031 AC: stable paging).
   */
  private orderBy(ascending: boolean): [SQL, SQL] {
    return ascending
      ? [asc(billingHistory.occurredAt), asc(billingHistory.id)]
      : [desc(billingHistory.occurredAt), desc(billingHistory.id)];
  }

  /**
   * Shared by the row query and its `count(*)` so both see the same population.
   * `candidateEventTypes` is `null` when the requested kinds cannot be narrowed on
   * `event_type` at all — see {@link listFilteredByKind}.
   */
  private buildWhere(tenantId: string, dto: ListActivityDto, candidateEventTypes: string[] | null = null): SQL {
    const conditions: (SQL | undefined)[] = [eq(billingHistory.tenantId, tenantId), isNull(billingHistory.deletedAt)];

    // `parseRangeBound`, not a bare `new Date`: both bounds are documented inclusive, and a
    // date-only `to` would otherwise mean midnight and exclude that whole day's events.
    if (dto.from) conditions.push(gte(billingHistory.occurredAt, parseRangeBound(dto.from, 'start')));
    if (dto.to) conditions.push(lte(billingHistory.occurredAt, parseRangeBound(dto.to, 'end')));
    // Parameterized IN over the indexed `event_type` column — values come from the mapper's
    // own inverse table, never from the request.
    if (candidateEventTypes && candidateEventTypes.length > 0) {
      conditions.push(inArray(billingHistory.eventType, candidateEventTypes));
    }

    // `and()` of a non-empty list always yields a condition; the fallback keeps the return
    // type honest without a non-null assertion.
    return and(...conditions) ?? sql`true`;
  }

  private async countRows(where: SQL): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(billingHistory)
      .where(where);
    return row?.count ?? 0;
  }

  /**
   * The price-id → plan index, loaded **once per request** (`plans` is a handful of rows) so
   * no item ever triggers its own query.
   *
   * Soft-deleted and inactive plans are included on purpose: a two-year-old upgrade event
   * points at whatever price id was live then, and dropping retired plans would turn a
   * historic `plan.changed` into a bare price id. Live rows are ordered first so that if a
   * retired plan somehow shares a price id with a live one, the live name wins
   * ({@link buildPlanPriceMap} keeps the first claim on each id).
   */
  private async loadPlanPriceMap(): Promise<PlanPriceMap> {
    const rows = await this.db
      .select({
        code: plans.code,
        name: plans.name,
        stripePriceIdMonthly: plans.stripePriceIdMonthly,
        stripePriceIdYearly: plans.stripePriceIdYearly,
      })
      .from(plans)
      .orderBy(sql`${plans.deletedAt} IS NOT NULL`, asc(plans.createdAt));

    return buildPlanPriceMap(rows);
  }
}
