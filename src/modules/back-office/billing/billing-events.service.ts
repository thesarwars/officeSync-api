import { Injectable, Inject } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lte, or } from 'drizzle-orm';
import { Logger } from 'nestjs-pino';

import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { parseRangeBound } from '../../../common/validators/parsable-date.validator';
import { createPaginatedResponse } from '../../../common/dto/pagination.dto';
import type { PaginatedResponse } from '../../../common/dto/pagination.dto';
import { billingHistory } from '../../billing/schema/billing.schema';
import { tenants } from '../../tenant/schema/tenant.schema';
import { redactStripePayload } from './payload-redaction.util';
import type { ListEventsDto } from './dto/list-events.dto';

/** Derived, never stored — see {@link deriveBillingEventSeverity}. */
export type BillingEventSeverity = 'info' | 'warning' | 'error';

/** A row of `GET /back-office/billing/events`. */
export interface BillingEventListItem {
  id: string;
  occurredAt: Date;
  eventType: string;
  stripeEventId: string | null;
  tenantId: string | null;
  workspaceName: string | null;
  /** The event's tenant was soft-deleted — history outlives the workspace (STORY-032 AC). */
  tenantDeleted: boolean;
  summary: string;
  severity: BillingEventSeverity;
  amountCents: number | null;
  currency: string | null;
}

/** `GET /back-office/billing/events/:id` — the redacted, allow-listed detail projection. */
export interface BillingEventDetail {
  id: string;
  occurredAt: Date;
  eventType: string;
  stripeEventId: string | null;
  tenantId: string | null;
  workspaceName: string | null;
  tenantDeleted: boolean;
  summary: string;
  severity: BillingEventSeverity;
  /** The redacted, size-capped projection — never the raw Stripe event. `null` when unparseable. */
  payload: unknown;
  /** `billing_history.payload` failed to `JSON.parse` — the row still 200s. */
  payloadUnparseable: boolean;
  /** The redacted projection exceeded 32 KB and was clipped. */
  payloadTruncated: boolean;
}

export interface BillingEventTypeCount {
  eventType: string;
  count: number;
}

export interface BillingEventsSummary {
  failuresLast24h: number;
  failuresLast7d: number;
  lastEventAt: Date | null;
  totalEvents: number;
}

const MAX_EVENT_TYPES = 100;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Event types whose severity is `error` or `warning` regardless of payload content — used
 * both by {@link deriveBillingEventSeverity} and by the `onlyFailures` / counters filters,
 * which need a predicate they can push down onto the indexed `event_type` column.
 *
 * `customer.subscription.updated` transitioning into `past_due` is also a `warning` (see
 * {@link isPastDueTransition}) but is deliberately **not** in this set: detecting it
 * requires inspecting `billing_history.payload`, a `text` column with no index, and doing
 * that for `onlyFailures`/the counters would mean scanning the table on every request
 * instead of using `event_type`. Such rows are still correctly marked `warning` wherever
 * they're read individually (list row, detail row) — only the *filter/counter* predicate
 * misses them. Documented rather than fixed, matching STORY-032's other known gaps.
 */
const FAILURE_EVENT_TYPES = [
  'invoice.payment_failed',
  'customer.subscription.deleted',
  'invoice.marked_uncollectible',
  'charge.failed',
  'charge.expired',
] as const;

/**
 * Exported for `activity-mapper.ts` (STORY-031), which narrows the same `unknown` payloads
 * this service does. Deliberately one implementation: two copies of "is this a plain object"
 * would be two places for the payload-narrowing rules to drift.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Escapes `%`/`_`/`\` so a user-supplied `q` is matched literally inside an ILIKE pattern. */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * `charge.failed`-family types, per STORY-032's severity rule. Stripe's other
 * charge-declined signals (`charge.expired`) are folded in here too since they represent
 * the same "money did not collect" class of event a monitor cares about.
 */
function isChargeFailedFamily(eventType: string): boolean {
  return eventType === 'charge.failed' || eventType === 'charge.expired';
}

/**
 * `customer.subscription.updated` transitioning **into** `past_due`. Requires inspecting
 * the parsed payload's `data.object.status` against `data.previous_attributes.status`; an
 * absent/unreadable `previous_attributes` is treated as "wasn't already past_due" — the
 * conservative choice for a monitor whose job is to surface, not to hide, a risky state.
 */
function isPastDueTransition(eventType: string, payload: unknown): boolean {
  if (eventType !== 'customer.subscription.updated') return false;
  if (!isRecord(payload) || !isRecord(payload.data) || !isRecord(payload.data.object)) return false;

  const currentStatus = payload.data.object.status;
  if (currentStatus !== 'past_due') return false;

  const previousAttributes = payload.data.previous_attributes;
  const previousStatus = isRecord(previousAttributes) ? previousAttributes.status : undefined;
  return previousStatus !== 'past_due';
}

/**
 * Derives the monitor's severity for one event. Never stored — recomputed from
 * `eventType` (and, for the one status-transition case, the parsed payload) every read,
 * per STORY-032 AC.
 */
export function deriveBillingEventSeverity(eventType: string, payload: unknown): BillingEventSeverity {
  if (eventType === 'invoice.payment_failed' || isChargeFailedFamily(eventType)) {
    return 'error';
  }

  if (eventType === 'customer.subscription.deleted' || eventType === 'invoice.marked_uncollectible') {
    return 'warning';
  }

  if (isPastDueTransition(eventType, payload)) {
    return 'warning';
  }

  return 'info';
}

/** `event.data.object` when the payload is a readable Stripe event — exported for STORY-031. */
export function extractDataObject(payload: unknown): Record<string, unknown> | undefined {
  if (!isRecord(payload) || !isRecord(payload.data)) return undefined;
  return isRecord(payload.data.object) ? payload.data.object : undefined;
}

/**
 * Money off a Stripe object, in minor units. Exported and reused by STORY-031's activity
 * mapper so the monitor and the per-organization timeline report the *same* number for the
 * same event — the field precedence below (`amount_due` before `amount_paid`) is a choice,
 * and having it live in one place is what keeps the two surfaces from disagreeing about
 * what a partially-paid invoice was worth.
 */
export function extractAmountCents(object: Record<string, unknown> | undefined): number | null {
  if (!object) return null;
  const candidate = object.amount_due ?? object.amount_paid ?? object.amount_captured ?? object.amount;
  return typeof candidate === 'number' ? candidate : null;
}

/** Upper-cased to match how `invoices.currency` is stored — exported for STORY-031. */
export function extractCurrency(object: Record<string, unknown> | undefined): string | null {
  if (!object || typeof object.currency !== 'string') return null;
  return object.currency.toUpperCase();
}

export interface BillingEventDescription {
  summary: string;
  amountCents: number | null;
  currency: string | null;
}

/**
 * One-line description + amount/currency for a billing event.
 *
 * // STORY-031 (done, partially): `activity-mapper.ts` now exists and owns the richer
 * // "describe this event" job for the per-organization timeline, but this function was
 * // **not** deleted in favour of it. The two answer different questions — the monitor wants
 * // one cross-tenant line per Stripe event, the timeline wants a from→to narrative with a
 * // closed `kind` set — and folding them together would either change the monitor's
 * // summaries (which STORY-032's spec pins) or drag the monitor's vocabulary into the
 * // timeline. What *is* shared is the layer where drift would actually hurt: `isRecord`,
 * // `extractDataObject`, `extractAmountCents` and `extractCurrency` are exported from this
 * // file and reused by the mapper, so the two surfaces cannot report different money or
 * // narrow the same payload differently. Merging the descriptions themselves stays open.
 * The `switch` mirrors `WebhookService.handleEvent`'s case list (`billing/webhook.service.ts`)
 * plus two additions (`invoice.marked_uncollectible`, the `charge.failed` family) that webhook
 * processing doesn't special-case but this monitor's severity rule does.
 */
export function describeBillingEvent(eventType: string, payload: unknown): BillingEventDescription {
  const object = extractDataObject(payload);
  const amountCents = extractAmountCents(object);
  const currency = extractCurrency(object);

  switch (eventType) {
    case 'checkout.session.completed':
      return { summary: 'Checkout session completed', amountCents, currency };
    case 'customer.subscription.created':
      return { summary: 'Subscription created', amountCents, currency };
    case 'customer.subscription.updated':
      return {
        summary: isPastDueTransition(eventType, payload) ? 'Subscription became past due' : 'Subscription updated',
        amountCents,
        currency,
      };
    case 'customer.subscription.deleted':
      return { summary: 'Subscription canceled', amountCents, currency };
    case 'invoice.created':
      return { summary: 'Invoice created', amountCents, currency };
    case 'invoice.finalized':
      return { summary: 'Invoice finalized', amountCents, currency };
    case 'invoice.paid':
      return { summary: 'Invoice paid', amountCents, currency };
    case 'invoice.payment_failed':
      return { summary: 'Invoice payment failed', amountCents, currency };
    case 'invoice.marked_uncollectible':
      return { summary: 'Invoice marked uncollectible', amountCents, currency };
    case 'payment_method.attached':
      return { summary: 'Payment method attached', amountCents, currency };
    case 'payment_method.detached':
      return { summary: 'Payment method detached', amountCents, currency };
    case 'payment_method.updated':
      return { summary: 'Payment method updated', amountCents, currency };
    default:
      if (isChargeFailedFamily(eventType)) {
        return { summary: 'Charge failed', amountCents, currency };
      }
      return { summary: `Stripe event: ${eventType}`, amountCents, currency };
  }
}

/**
 * Platform-wide Stripe-event feed (EPIC-06, STORY-032). Cross-tenant by design: every
 * query joins `billing_history` to `tenants` (`LEFT JOIN`, no `tenants.deleted_at`
 * filter — see the class-level note) and never scopes by the caller's own tenant, unlike
 * every other service in the codebase.
 *
 * `billing_history.payload` is a `text` column with a `$type<Record<string, any>>()` cast
 * that is **not enforced at runtime** — every read here treats it as an opaque string,
 * `JSON.parse`s it inside a `try/catch`, and narrows the result from `unknown`. A
 * malformed row degrades gracefully; it never 500s a route. The parsed payload is used
 * only to derive `summary`/`amountCents`/`currency`/`severity` and — on the detail route
 * only — to feed {@link redactStripePayload}; the raw string is never assigned onto a
 * returned object.
 */
@Injectable()
export class BillingEventsService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  async listEvents(query: ListEventsDto): Promise<PaginatedResponse<BillingEventListItem>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const offset = (page - 1) * limit;
    const ascending = query.sortOrder === 'asc';

    const where = this.buildWhere(query);

    const rows = await this.db
      .select({
        id: billingHistory.id,
        occurredAt: billingHistory.occurredAt,
        eventType: billingHistory.eventType,
        stripeEventId: billingHistory.stripeEventId,
        payload: billingHistory.payload,
        tenantId: billingHistory.tenantId,
        workspaceName: tenants.name,
        tenantDeletedAt: tenants.deletedAt,
      })
      .from(billingHistory)
      .leftJoin(tenants, eq(tenants.id, billingHistory.tenantId))
      .where(where)
      // Fixed `occurred_at, id` ordering per STORY-032 AC (`sortBy` is not honored here —
      // only `sortOrder` toggles direction); `id` is the tie-breaker so pagination stays
      // stable across a page boundary when two events share the same `occurred_at`.
      .orderBy(
        ascending ? asc(billingHistory.occurredAt) : desc(billingHistory.occurredAt),
        ascending ? asc(billingHistory.id) : desc(billingHistory.id),
      )
      .limit(limit)
      .offset(offset);

    const [totalRow] = await this.db
      .select({ value: count() })
      .from(billingHistory)
      .leftJoin(tenants, eq(tenants.id, billingHistory.tenantId))
      .where(where);

    const data = rows.map((row) => {
      const { payload } = this.parsePayload(row.payload, row.id);
      const { summary, amountCents, currency } = describeBillingEvent(row.eventType, payload);

      return {
        id: row.id,
        occurredAt: row.occurredAt,
        eventType: row.eventType,
        stripeEventId: row.stripeEventId,
        tenantId: row.tenantId,
        workspaceName: row.workspaceName,
        tenantDeleted: row.tenantId !== null && row.tenantDeletedAt !== null,
        summary,
        severity: deriveBillingEventSeverity(row.eventType, payload),
        amountCents,
        currency,
      };
    });

    return createPaginatedResponse(data, Number(totalRow?.value ?? 0), page, limit);
  }

  async getEventTypes(): Promise<BillingEventTypeCount[]> {
    const rows = await this.db
      .select({ eventType: billingHistory.eventType, value: count() })
      .from(billingHistory)
      .where(isNull(billingHistory.deletedAt))
      .groupBy(billingHistory.eventType)
      .orderBy(desc(count()))
      .limit(MAX_EVENT_TYPES);

    return rows.map((row) => ({ eventType: row.eventType, count: Number(row.value) }));
  }

  async getSummary(): Promise<BillingEventsSummary> {
    const now = Date.now();
    const since24h = new Date(now - ONE_DAY_MS);
    const since7d = new Date(now - 7 * ONE_DAY_MS);

    const [failures24h] = await this.db
      .select({ value: count() })
      .from(billingHistory)
      .where(
        and(
          isNull(billingHistory.deletedAt),
          inArray(billingHistory.eventType, FAILURE_EVENT_TYPES),
          gte(billingHistory.occurredAt, since24h),
        ),
      );

    const [failures7d] = await this.db
      .select({ value: count() })
      .from(billingHistory)
      .where(
        and(
          isNull(billingHistory.deletedAt),
          inArray(billingHistory.eventType, FAILURE_EVENT_TYPES),
          gte(billingHistory.occurredAt, since7d),
        ),
      );

    const [totalRow] = await this.db
      .select({ value: count() })
      .from(billingHistory)
      .where(isNull(billingHistory.deletedAt));

    const [lastRow] = await this.db
      .select({ occurredAt: billingHistory.occurredAt })
      .from(billingHistory)
      .where(isNull(billingHistory.deletedAt))
      .orderBy(desc(billingHistory.occurredAt))
      .limit(1);

    return {
      failuresLast24h: Number(failures24h?.value ?? 0),
      failuresLast7d: Number(failures7d?.value ?? 0),
      lastEventAt: lastRow?.occurredAt ?? null,
      totalEvents: Number(totalRow?.value ?? 0),
    };
  }

  /**
   * `null` when no non-deleted `billing_history` row matches `id` — the controller (a
   * later phase) is expected to turn that into a 404, per STORY-032 AC.
   */
  async getEventById(id: string): Promise<BillingEventDetail | null> {
    const [row] = await this.db
      .select({
        id: billingHistory.id,
        occurredAt: billingHistory.occurredAt,
        eventType: billingHistory.eventType,
        stripeEventId: billingHistory.stripeEventId,
        payload: billingHistory.payload,
        tenantId: billingHistory.tenantId,
        workspaceName: tenants.name,
        tenantDeletedAt: tenants.deletedAt,
      })
      .from(billingHistory)
      .leftJoin(tenants, eq(tenants.id, billingHistory.tenantId))
      .where(and(eq(billingHistory.id, id), isNull(billingHistory.deletedAt)))
      .limit(1);

    if (!row) return null;

    const { payload, unparseable: payloadUnparseable } = this.parsePayload(row.payload, row.id);

    const { summary } = describeBillingEvent(row.eventType, payload);
    // Redaction happens right here, at the service boundary, and only its return value is
    // ever assigned onto the response object below — the raw/parsed payload local variable
    // is never itself placed on a returned object, so a later refactor can't accidentally
    // serialize it (STORY-032 AC).
    const { payload: redactedPayload, truncated } = redactStripePayload(payload);

    return {
      id: row.id,
      occurredAt: row.occurredAt,
      eventType: row.eventType,
      stripeEventId: row.stripeEventId,
      tenantId: row.tenantId,
      workspaceName: row.workspaceName,
      tenantDeleted: row.tenantId !== null && row.tenantDeletedAt !== null,
      summary,
      severity: deriveBillingEventSeverity(row.eventType, payload),
      payload: payloadUnparseable ? null : redactedPayload,
      payloadUnparseable,
      payloadTruncated: payloadUnparseable ? false : truncated,
    };
  }

  /**
   * `billing_history.payload` is declared `text('payload').$type<Record<string, any>>()` —
   * a compile-time cast the runtime column does not honor. Drizzle hands back a `string`
   * (or `null`) at runtime regardless of what the type says, so `raw` here is deliberately
   * typed `unknown` rather than trusted as `Record<string, any>`, `JSON.parse`d inside a
   * `try/catch`, and the result narrowed from `unknown` by every caller. A malformed row
   * yields `{ payload: null, unparseable: true }` and is logged, never thrown.
   */
  private parsePayload(raw: unknown, billingHistoryId: string): { payload: unknown; unparseable: boolean } {
    if (typeof raw !== 'string' || raw.length === 0) {
      return { payload: null, unparseable: false };
    }

    try {
      return { payload: JSON.parse(raw) as unknown, unparseable: false };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn({ err, billingHistoryId }, 'billing_history.payload failed to parse');
      return { payload: null, unparseable: true };
    }
  }

  /**
   * Shared by `listEvents`'s row query and its `count(*)` — both must see the same
   * population. `deleted_at IS NULL` applies to `billing_history` only: **no**
   * `tenants.deleted_at` filter, since billing history outlives the workspace (soft-deleted
   * tenants' events still list, marked `tenantDeleted: true` — STORY-032 AC).
   */
  private buildWhere(query: ListEventsDto) {
    const conditions = [isNull(billingHistory.deletedAt)];

    if (query.eventType?.length) {
      // Parameterized IN over the indexed event_type column — values are bound, never
      // string-interpolated; the DTO already caps the array length and each string's size.
      conditions.push(inArray(billingHistory.eventType, query.eventType));
    }

    if (query.tenantId) {
      conditions.push(eq(billingHistory.tenantId, query.tenantId));
    }

    if (query.from) {
      conditions.push(gte(billingHistory.occurredAt, parseRangeBound(query.from, 'start')));
    }

    if (query.to) {
      conditions.push(lte(billingHistory.occurredAt, parseRangeBound(query.to, 'end')));
    }

    if (query.onlyFailures) {
      conditions.push(inArray(billingHistory.eventType, FAILURE_EVENT_TYPES));
    }

    if (query.q) {
      const pattern = `%${escapeLikePattern(query.q)}%`;
      const qCondition = or(ilike(billingHistory.stripeEventId, pattern), ilike(tenants.name, pattern));
      if (qCondition) conditions.push(qCondition);
    }

    return and(...conditions);
  }
}
