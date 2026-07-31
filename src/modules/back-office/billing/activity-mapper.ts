import { planIntervalEnum } from '../../billing/schema/billing.schema';
import { extractAmountCents, extractCurrency, extractDataObject, isRecord } from './billing-events.service';

/**
 * activity-mapper.ts (EPIC-06, STORY-031)
 *
 * Turns one stored Stripe event (`billing_history` row) into one line of an organization's
 * subscription story. **Pure**: no DB, no I/O, no logger — every input arrives as an
 * argument, so the whole derivation is unit-testable against fixture payloads captured from
 * a real Stripe API version.
 *
 * The single `switch` in {@link describeActivity} deliberately mirrors
 * `WebhookService.handleEvent`'s case list (`modules/billing/webhook.service.ts`) so the two
 * stay comparable: when EPIC-04 starts handling a new event type, the diff shows immediately
 * whether this timeline says anything about it.
 *
 * Everything here is best-effort by design (STORY-031): `billing_history.payload` is a `text`
 * column whose shape depends on the Stripe API version that wrote it, so every access is
 * optional-chained and narrowed from `unknown`. Nothing in this file throws — an unreadable
 * or unrecognised payload degrades to `kind: 'other'` rather than failing a page. The
 * timeline is *observed events*, not an authoritative financial ledger.
 */

type PlanIntervalValue = (typeof planIntervalEnum.enumValues)[number];

/**
 * The closed set of activity kinds (STORY-031 AC). Exported so the query DTO validates
 * against exactly the values this mapper can produce — a filter for a kind the mapper never
 * emits would silently return an empty page.
 */
export const ACTIVITY_KINDS = [
  'subscription.started',
  'plan.changed',
  'status.changed',
  'renewed',
  'cancel_scheduled',
  'cancel_reverted',
  'subscription.canceled',
  'invoice.paid',
  'invoice.payment_failed',
  'card.changed',
  'other',
] as const;

export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/**
 * One side of a plan change. `planCode`/`planName`/`interval` are `null` when the Stripe
 * price id maps to no local `plans` row (STORY-031 AC) — `stripePriceId` is then the only
 * thing known about that side, and the client renders it as the fallback label.
 *
 * `interval` comes from **which price column matched** (`stripe_price_id_monthly` vs
 * `stripe_price_id_yearly`), not from `plans.interval`: one plan row carries both price ids,
 * so `plans.interval` would report "monthly" for a subscription billing yearly.
 */
export interface ActivityPlanRef {
  planCode: string | null;
  planName: string | null;
  interval: PlanIntervalValue | null;
  stripePriceId: string | null;
}

/**
 * `from`/`to` carry whatever the transition is *about*: an {@link ActivityPlanRef} on
 * `plan.changed`, a raw Stripe status string on `status.changed`, and `null` on kinds whose
 * direction is already fully encoded by the kind itself (`cancel_scheduled` vs
 * `cancel_reverted`) or that have no two sides at all.
 */
export type ActivityEndpoint = string | ActivityPlanRef | null;

/** One line of the timeline — the `data[]` element of the activity endpoint. */
export interface ActivityItem {
  id: string;
  occurredAt: Date;
  kind: ActivityKind;
  title: string;
  /** A human sentence about this event, or `null` when the title says everything. */
  detail: string | null;
  from: ActivityEndpoint;
  to: ActivityEndpoint;
  amountCents: number | null;
  currency: string | null;
  /** The raw Stripe type, always — the timeline never hides what it was derived from. */
  eventType: string;
  stripeEventId: string | null;
  invoiceUrl: string | null;
}

/** The `billing_history` columns the mapper needs. */
export interface ActivitySourceRow {
  id: string;
  occurredAt: Date;
  eventType: string;
  stripeEventId: string | null;
  /**
   * The `billing_history.payload` value. Typed `unknown` on purpose: the column is
   * `text('payload').$type<Record<string, any>>()`, a compile-time cast the runtime does not
   * honor — Drizzle hands back the JSON *string* the webhook wrote. Both forms are accepted
   * here (raw string or already-parsed object); see {@link coerceEventPayload}.
   */
  payload: unknown;
}

/** A resolved plan, keyed by the Stripe price id that identified it. */
export interface PlanPriceEntry {
  planCode: string;
  planName: string;
  interval: PlanIntervalValue;
}

/** Built once per request by the service — `plans` is tiny, and never queried per item. */
export type PlanPriceMap = ReadonlyMap<string, PlanPriceEntry>;

/** The `plans` columns {@link buildPlanPriceMap} needs, in the caller's preference order. */
export interface PlanPriceRow {
  code: string;
  name: string;
  stripePriceIdMonthly: string | null;
  stripePriceIdYearly: string | null;
}

/**
 * `previous_attributes` keys a pure renewal is allowed to carry. Stripe bumps
 * `latest_invoice` on every renewal, and in current API versions the period boundaries live
 * on the subscription *items* rather than the subscription — so `items` is tolerated too,
 * but only when {@link describeSubscriptionUpdate} has actually *ruled out* a price change
 * rather than merely failed to find one (see {@link isRenewalOnly}'s `itemsTolerated`).
 * Any other key means something else moved, and the event is not a renewal.
 */
const RENEWAL_TOLERATED_KEYS = new Set(['current_period_start', 'current_period_end', 'items', 'latest_invoice']);

/** The keys whose presence in `previous_attributes` proves the billing period actually rolled. */
const PERIOD_BOUNDARY_KEYS = ['current_period_start', 'current_period_end'] as const;

/** Largest millisecond value `new Date(...).toISOString()` can render without throwing. */
const MAX_EPOCH_MS = 8.64e15;

/**
 * Stripe event types that can produce each kind — the **inverse** of
 * {@link describeActivity}'s switch, and the only reason the `kind` filter does not have to
 * parse every row an organization has ever produced. Must be kept in sync with that switch:
 * a type missing here makes a filtered query silently drop items it should return.
 *
 * `'other'` is deliberately absent: it is the open complement (any unmapped Stripe type, plus
 * every mapped type whose payload turned out to say nothing), so it cannot be narrowed to a
 * candidate set at all — see `candidateEventTypesForKinds`.
 */
const EVENT_TYPES_BY_KIND: Readonly<Record<Exclude<ActivityKind, 'other'>, readonly string[]>> = {
  'subscription.started': ['customer.subscription.created'],
  // These five all come out of the same Stripe type — narrowing on `event_type` cuts the work
  // down without deciding the answer, which is still the payload's to give.
  'plan.changed': ['customer.subscription.updated'],
  'status.changed': ['customer.subscription.updated'],
  renewed: ['customer.subscription.updated'],
  cancel_scheduled: ['customer.subscription.updated'],
  cancel_reverted: ['customer.subscription.updated'],
  'subscription.canceled': ['customer.subscription.deleted'],
  'invoice.paid': ['invoice.paid'],
  'invoice.payment_failed': ['invoice.payment_failed'],
  'card.changed': ['payment_method.attached', 'payment_method.detached', 'payment_method.updated'],
};

/**
 * The `event_type` values worth reading for the requested kinds, or `null` when the request
 * cannot be narrowed at all (i.e. `other` is among them) and every row has to be considered.
 */
export function candidateEventTypesForKinds(kinds: readonly ActivityKind[]): string[] | null {
  if (kinds.includes('other')) return null;

  const types = new Set<string>();
  for (const kind of kinds) {
    if (kind === 'other') continue;
    for (const eventType of EVENT_TYPES_BY_KIND[kind]) types.add(eventType);
  }

  return types.size > 0 ? [...types] : null;
}

/**
 * Indexes plan rows by both of their Stripe price ids. Rows are consumed in the order given
 * and the **first** row claiming a price id wins, so a caller that puts live plans before
 * retired ones gets the live name for a price id two rows happen to share.
 */
export function buildPlanPriceMap(rows: readonly PlanPriceRow[]): PlanPriceMap {
  const map = new Map<string, PlanPriceEntry>();

  for (const row of rows) {
    if (row.stripePriceIdMonthly && !map.has(row.stripePriceIdMonthly)) {
      map.set(row.stripePriceIdMonthly, { planCode: row.code, planName: row.name, interval: 'month' });
    }
    if (row.stripePriceIdYearly && !map.has(row.stripePriceIdYearly)) {
      map.set(row.stripePriceIdYearly, { planCode: row.code, planName: row.name, interval: 'year' });
    }
  }

  return map;
}

/**
 * Narrows a stored payload to a plain object, or `null` when it cannot be read.
 *
 * Accepts both the raw `text` column value (a JSON string) and an already-parsed object, so a
 * fixture test can hand this `'not json'`, `null`, or a truncated string directly. `JSON.parse`
 * runs inside a `try/catch`; a parse failure is a `null` return, never a throw. The caller
 * that has a logger (the service) is the one that records the degradation.
 */
export function coerceEventPayload(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    if (raw.length === 0) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  return isRecord(raw) ? raw : null;
}

/**
 * One `billing_history` row → one timeline item. Total: every input, including a `null`,
 * truncated, or non-JSON payload, produces an item. Rows are **never** dropped — the feed is
 * one-for-one with `billing_history` and the client decides what to hide (STORY-031 AC).
 */
export function mapEventToActivity(row: ActivitySourceRow, planPriceMap: PlanPriceMap): ActivityItem {
  const payload = coerceEventPayload(row.payload);

  // Unreadable payload: nothing can be derived, so the raw Stripe type *is* the title and the
  // item degrades to `other` (STORY-031 AC). Note this outranks the switch below — an
  // `invoice.paid` row whose payload is truncated must not claim `kind: 'invoice.paid'` with
  // no amount attached, which would read as a $0 payment.
  if (payload === null) {
    return {
      id: row.id,
      occurredAt: row.occurredAt,
      kind: 'other',
      title: row.eventType,
      detail: null,
      from: null,
      to: null,
      amountCents: null,
      currency: null,
      eventType: row.eventType,
      stripeEventId: row.stripeEventId,
      invoiceUrl: null,
    };
  }

  const object = extractDataObject(payload);
  const narrative = describeActivity(row.eventType, payload, object, planPriceMap);
  const money = extractInvoiceFacts(row.eventType, object);

  return {
    id: row.id,
    occurredAt: row.occurredAt,
    kind: narrative.kind,
    title: narrative.title,
    detail: narrative.detail,
    from: narrative.from,
    to: narrative.to,
    amountCents: money.amountCents,
    currency: money.currency,
    eventType: row.eventType,
    stripeEventId: row.stripeEventId,
    invoiceUrl: money.invoiceUrl,
  };
}

/** What the event *means*, before money and links are attached. */
interface ActivityNarrative {
  kind: ActivityKind;
  title: string;
  detail: string | null;
  from: ActivityEndpoint;
  to: ActivityEndpoint;
}

/**
 * The one `switch`, mirroring `WebhookService.handleEvent`'s case list.
 *
 * `checkout.session.completed` is deliberately **not** `subscription.started`: Stripe sends it
 * alongside `customer.subscription.created` for the same signup, and mapping both would put
 * two "subscription started" entries on the timeline for one moment. The subscription event is
 * the authoritative one (it carries the subscribed price), so checkout completion is recorded
 * as `other` with a readable title.
 */
function describeActivity(
  eventType: string,
  payload: Record<string, unknown>,
  object: Record<string, unknown> | undefined,
  planPriceMap: PlanPriceMap,
): ActivityNarrative {
  switch (eventType) {
    case 'checkout.session.completed':
      return { kind: 'other', title: 'Checkout completed', detail: null, from: null, to: null };

    case 'customer.subscription.created': {
      const to = resolvePlanRef(firstPriceId(object), planPriceMap);
      return {
        kind: 'subscription.started',
        title: 'Subscription started',
        detail: to ? `Started on ${planLabel(to)}` : null,
        from: null,
        to,
      };
    }

    case 'customer.subscription.updated':
      return describeSubscriptionUpdate(payload, object, planPriceMap);

    case 'customer.subscription.deleted': {
      // `from` is the plan that was being paid for; there is no `to` — the subscription is
      // gone, not moved somewhere.
      const from = resolvePlanRef(firstPriceId(object), planPriceMap);
      return {
        kind: 'subscription.canceled',
        title: 'Subscription canceled',
        detail: from ? `Canceled ${planLabel(from)}` : null,
        from,
        to: null,
      };
    }

    case 'invoice.created':
      return { kind: 'other', title: 'Invoice created', detail: invoiceDetail(object), from: null, to: null };

    case 'invoice.finalized':
      return { kind: 'other', title: 'Invoice finalized', detail: invoiceDetail(object), from: null, to: null };

    case 'invoice.paid':
      return { kind: 'invoice.paid', title: 'Invoice paid', detail: invoiceDetail(object), from: null, to: null };

    case 'invoice.payment_failed':
      return {
        kind: 'invoice.payment_failed',
        title: 'Invoice payment failed',
        detail: invoiceDetail(object),
        from: null,
        to: null,
      };

    case 'payment_method.attached':
      return {
        kind: 'card.changed',
        title: 'Payment method attached',
        detail: cardDetail(object),
        from: null,
        to: null,
      };

    case 'payment_method.detached':
      return {
        kind: 'card.changed',
        title: 'Payment method removed',
        detail: cardDetail(object),
        from: null,
        to: null,
      };

    case 'payment_method.updated':
      return {
        kind: 'card.changed',
        title: 'Payment method updated',
        detail: cardDetail(object),
        from: null,
        to: null,
      };

    default:
      // Types EPIC-04 records for completeness but does not handle. Still emitted, with the
      // raw Stripe type as the title — the API does not silently drop history.
      return { kind: 'other', title: eventType, detail: null, from: null, to: null };
  }
}

/**
 * `customer.subscription.updated` is the one Stripe type that carries five different stories,
 * separable only through `data.previous_attributes` — the snapshot of the fields that changed,
 * *as they were before*. Without it nothing can be said about what moved, so the event
 * degrades to `other` rather than guessing.
 *
 * The checks are ordered by narrative weight: a plan change outranks a status change outranks
 * a cancellation flag flip outranks a plain renewal. An event that did several at once (a
 * downgrade that also recovered the subscription from `past_due`, say) is reported as the
 * strongest of them — one row of `billing_history` is one line of the timeline.
 */
function describeSubscriptionUpdate(
  payload: Record<string, unknown>,
  object: Record<string, unknown> | undefined,
  planPriceMap: PlanPriceMap,
): ActivityNarrative {
  const previous = extractPreviousAttributes(payload);
  if (!previous) {
    return { kind: 'other', title: 'Subscription updated', detail: null, from: null, to: null };
  }

  const currentPriceId = firstPriceId(object);
  const previousPriceId = firstPriceId(previous);

  // Both sides must be known: `previous_attributes.items` is also present on a renewal (the
  // period moved on the item), and there the two price ids are equal, which is exactly what
  // separates test scenario 1 from test scenario 3.
  if (currentPriceId !== null && previousPriceId !== null && currentPriceId !== previousPriceId) {
    const from = resolvePlanRef(previousPriceId, planPriceMap);
    const to = resolvePlanRef(currentPriceId, planPriceMap);
    return {
      kind: 'plan.changed',
      title: 'Plan changed',
      detail: from && to ? `${planLabel(from)} → ${planLabel(to)}` : null,
      from,
      to,
    };
  }

  const currentStatus = readString(object, 'status');
  const previousStatus = readString(previous, 'status');
  if (previousStatus !== null && previousStatus !== currentStatus) {
    return {
      kind: 'status.changed',
      title: 'Subscription status changed',
      detail: `${previousStatus} → ${currentStatus ?? 'unknown'}`,
      from: previousStatus,
      to: currentStatus,
    };
  }

  const previousCancel = readBoolean(previous, 'cancel_at_period_end');
  const currentCancel = readBoolean(object, 'cancel_at_period_end');
  if (previousCancel !== null && currentCancel !== null && previousCancel !== currentCancel) {
    // `from`/`to` stay `null` here: the direction of the flip is already the whole difference
    // between the two kinds, and `from: false, to: true` would add nothing a client can render.
    const endsOn = isoDateFromEpochSeconds(readNumber(object, 'cancel_at') ?? periodEndSeconds(object));
    return currentCancel
      ? {
          kind: 'cancel_scheduled',
          title: 'Cancellation scheduled',
          detail: endsOn ? `Ends ${endsOn}` : 'Ends at the end of the current period',
          from: null,
          to: null,
        }
      : {
          kind: 'cancel_reverted',
          title: 'Cancellation reverted',
          detail: 'The subscription will renew again',
          from: null,
          to: null,
        };
  }

  // A price id readable on one side but not the other leaves the plan question *unanswered*,
  // not answered "unchanged": the plan-change branch above requires both sides, so it stays
  // silent either way. The renewal branch below must not then tolerate
  // `previous_attributes.items` on the strength of a comparison that never happened — that
  // would narrate "Subscription renewed" over a payload whose plan may well have moved.
  const priceChangeRuledOut = previousPriceId === null || currentPriceId !== null;

  if (isRenewalOnly(previous, object, priceChangeRuledOut)) {
    const renewsThrough = isoDateFromEpochSeconds(periodEndSeconds(object));
    return {
      kind: 'renewed',
      title: 'Subscription renewed',
      detail: renewsThrough ? `Renewed through ${renewsThrough}` : null,
      from: null,
      to: null,
    };
  }

  return { kind: 'other', title: 'Subscription updated', detail: null, from: null, to: null };
}

/**
 * A renewal is a `previous_attributes` that moved **only** period boundaries: the plan, the
 * status and the cancellation flag have already been ruled out by the caller, so all that is
 * left is to confirm a period key actually moved and that nothing outside
 * {@link RENEWAL_TOLERATED_KEYS} came along with it. An unrecognised key means something else
 * changed and the event falls through to `other` — better a generic line than a timeline that
 * claims a renewal that never happened.
 *
 * `itemsTolerated` is that same principle applied to the one tolerated key that can *hide* a
 * plan change: when the caller could not compare the two price ids (one side unreadable), an
 * `items` snapshot proves nothing about whether the plan held still, so it disqualifies the
 * renewal instead of being waved through.
 */
function isRenewalOnly(
  previous: Record<string, unknown>,
  object: Record<string, unknown> | undefined,
  itemsTolerated: boolean,
): boolean {
  const keys = Object.keys(previous);
  if (keys.length === 0) return false;

  for (const key of keys) {
    if (!RENEWAL_TOLERATED_KEYS.has(key)) return false;
    if (key === 'items' && !itemsTolerated) return false;
  }

  return hasPeriodBoundaryMoved(previous, object);
}

/**
 * Whether a period boundary actually **moved** — the previous value compared against the
 * current one, not merely present.
 *
 * `previous_attributes.items` is Stripe's snapshot of the *whole* previous item list, so every
 * item field is there regardless of what changed: on a mid-cycle seat change the period
 * boundaries appear in the snapshot holding exactly the values they still hold. Testing
 * presence therefore reports a renewal for any item-level edit — a quantity change, a tax rate,
 * a discount — and stamps it with a "Renewed through <current period end>" date an operator
 * reads as a billing fact. Compare the values.
 *
 * Boundaries live on the subscription in older Stripe API versions and on each subscription
 * *item* in current ones (which is why `WebhookService.onSubscriptionEvent` reads
 * `item.current_period_start`). Both shapes count, and each is compared against its own
 * counterpart on the current object.
 */
function hasPeriodBoundaryMoved(
  previous: Record<string, unknown>,
  object: Record<string, unknown> | undefined,
): boolean {
  for (const key of PERIOD_BOUNDARY_KEYS) {
    if (key in previous && !sameEpoch(previous[key], object?.[key])) return true;
  }

  const previousItems = subscriptionItems(previous);
  const currentItems = subscriptionItems(object);

  for (const [index, previousItem] of previousItems.entries()) {
    // Positional pairing: Stripe's snapshot preserves item order, and this product sells
    // single-item subscriptions, so index 0 against index 0 is the real comparison. A missing
    // counterpart means the item list itself changed, which is not a renewal.
    const currentItem = currentItems[index];
    if (!currentItem) return false;

    for (const key of PERIOD_BOUNDARY_KEYS) {
      if (key in previousItem && !sameEpoch(previousItem[key], currentItem[key])) return true;
    }
  }

  return false;
}

/**
 * Whether two Stripe epoch-second values are the same instant. Anything non-numeric on either
 * side counts as "not the same" only when the other side is a number — two unreadable values
 * are treated as unchanged, so a garbled payload degrades to `other` rather than inventing a
 * renewal out of it.
 */
function sameEpoch(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a !== 'number' && typeof b !== 'number') return true;
  return false;
}

/** `data.previous_attributes` — present only on `*.updated` events, and only for what changed. */
function extractPreviousAttributes(payload: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!isRecord(payload.data)) return undefined;
  return isRecord(payload.data.previous_attributes) ? payload.data.previous_attributes : undefined;
}

/** The `items.data[]` entries of a subscription (or of a `previous_attributes` snapshot). */
function subscriptionItems(source: Record<string, unknown> | undefined): Record<string, unknown>[] {
  if (!source || !isRecord(source.items) || !Array.isArray(source.items.data)) return [];
  return source.items.data.filter(isRecord);
}

/**
 * The Stripe price id a subscription (or a `previous_attributes` snapshot of one) is billing
 * on. Reads the first item — this product sells single-item subscriptions — and falls back to
 * the legacy top-level `plan` object that older stored events still carry.
 */
function firstPriceId(source: Record<string, unknown> | undefined): string | null {
  for (const item of subscriptionItems(source)) {
    if (isRecord(item.price)) {
      const id = readString(item.price, 'id');
      if (id !== null) return id;
    }
    if (typeof item.price === 'string') return item.price;
    if (isRecord(item.plan)) {
      const id = readString(item.plan, 'id');
      if (id !== null) return id;
    }
  }

  if (source && isRecord(source.plan)) {
    return readString(source.plan, 'id');
  }

  return null;
}

/** A price id resolved against the request's plan map; `null` only when there is no price id. */
export function resolvePlanRef(stripePriceId: string | null, planPriceMap: PlanPriceMap): ActivityPlanRef | null {
  if (stripePriceId === null) return null;

  const entry = planPriceMap.get(stripePriceId);
  if (!entry) {
    // Unknown price id (a plan deleted from `plans`, or one created directly in Stripe):
    // the raw id is all that is known, and `planCode: null` says so explicitly.
    return { planCode: null, planName: null, interval: null, stripePriceId };
  }

  return { planCode: entry.planCode, planName: entry.planName, interval: entry.interval, stripePriceId };
}

/** `Pro (monthly)`, or the bare price id when the plan could not be resolved. */
function planLabel(ref: ActivityPlanRef): string {
  const name = ref.planName ?? ref.stripePriceId ?? 'unknown plan';
  if (ref.interval === 'month') return `${name} (monthly)`;
  if (ref.interval === 'year') return `${name} (yearly)`;
  return name;
}

/**
 * Amount, currency and hosted URL for invoice-shaped events. Amount/currency come from the
 * shared `billing-events.service` helpers, so the platform monitor and this timeline can never
 * report different money for the same event.
 */
function extractInvoiceFacts(
  eventType: string,
  object: Record<string, unknown> | undefined,
): { amountCents: number | null; currency: string | null; invoiceUrl: string | null } {
  const isInvoice = eventType.startsWith('invoice.') || readString(object, 'object') === 'invoice';
  if (!isInvoice) return { amountCents: null, currency: null, invoiceUrl: null };

  return {
    amountCents: extractAmountCents(object),
    currency: extractCurrency(object),
    invoiceUrl: readString(object, 'hosted_invoice_url'),
  };
}

/** `Invoice ABC-0001` when the invoice carries a number — the operator's handle on it. */
function invoiceDetail(object: Record<string, unknown> | undefined): string | null {
  const number = readString(object, 'number');
  return number === null ? null : `Invoice ${number}`;
}

/**
 * `Visa ending 4242`. Brand and last4 are the same two card fields STORY-032's redaction
 * allow-list already exposes and STORY-030's detail page already shows — nothing further off
 * the payment method (fingerprint, wallet details, billing address) is read here.
 */
function cardDetail(object: Record<string, unknown> | undefined): string | null {
  const card = object && isRecord(object.card) ? object.card : undefined;
  const brand = readString(card, 'brand');
  const last4 = readString(card, 'last4');

  if (brand === null && last4 === null) return null;
  if (last4 === null) return brand;
  return brand === null ? `Card ending ${last4}` : `${brand} ending ${last4}`;
}

/** The current period end, from the subscription or from its first item. */
function periodEndSeconds(object: Record<string, unknown> | undefined): number | null {
  const top = readNumber(object, 'current_period_end');
  if (top !== null) return top;

  for (const item of subscriptionItems(object)) {
    const value = readNumber(item, 'current_period_end');
    if (value !== null) return value;
  }

  return null;
}

/**
 * `2026-08-31` from Stripe's epoch seconds. Returns `null` for anything non-finite or beyond
 * the range `Date#toISOString` can render — that method *throws* a `RangeError` on an invalid
 * date, and this mapper must never throw over a bad payload field.
 */
function isoDateFromEpochSeconds(seconds: number | null): string | null {
  if (seconds === null) return null;

  const ms = seconds * 1000;
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_EPOCH_MS) return null;

  return new Date(ms).toISOString().slice(0, 10);
}

function readString(source: Record<string, unknown> | undefined, key: string): string | null {
  const value = source?.[key];
  return typeof value === 'string' ? value : null;
}

function readNumber(source: Record<string, unknown> | undefined, key: string): number | null {
  const value = source?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readBoolean(source: Record<string, unknown> | undefined, key: string): boolean | null {
  const value = source?.[key];
  return typeof value === 'boolean' ? value : null;
}
