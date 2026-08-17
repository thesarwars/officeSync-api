import { STRIPE_API_VERSION } from '../../billing/stripe.constants';
import {
  ACTIVITY_KINDS,
  buildPlanPriceMap,
  candidateEventTypesForKinds,
  coerceEventPayload,
  mapEventToActivity,
  resolvePlanRef,
} from './activity-mapper';
import type {
  ActivityEndpoint,
  ActivityItem,
  ActivityKind,
  ActivityPlanRef,
  ActivitySourceRow,
  PlanPriceMap,
} from './activity-mapper';

/**
 * STORY-031 — `activity-mapper.ts` unit suite.
 *
 * The mapper is pure, so this is where the derivation logic is actually proven: every scenario
 * the story numbers (1-7) is exercised here against fixtures shaped exactly like what
 * `WebhookService.handleEvent` stores — `payload = JSON.stringify(event)`, so
 * `previous_attributes` sits at `event.data.previous_attributes` and the mapper's input is a
 * JSON *string*, not the `Record<string, any>` the `text` column's `$type<>()` claims.
 *
 * The endpoint-level scenarios (8-11: ordering, completeness, filters, authority/404/audit)
 * live in `test/integration/backoffice-subscription-activity.int-spec.ts`, which needs a real
 * app and a real database; nothing in this file touches either.
 */

// --------------------------------------------------------------------------------------------
// Fixture constants
// --------------------------------------------------------------------------------------------

const TENANT_ID = '2f3a1b7c-9d4e-4f10-8a52-6c1d0e7b4a31';
const CUSTOMER_ID = 'cus_TQe0StoRy031Fx';
const SUBSCRIPTION_ID = 'sub_1SQe0StoRy031Fixture';
const SUBSCRIPTION_ITEM_ID = 'si_TQe0StoRy031Fx';

const PRICE_PRO_MONTHLY = 'price_1SQeProMonthly0031';
const PRICE_PRO_YEARLY = 'price_1SQeProYearly00031';
const PRICE_BUSINESS_MONTHLY = 'price_1SQeBusinessMonth31';
const PRICE_BUSINESS_YEARLY = 'price_1SQeBusinessYear031';
/** A price id no `plans` row claims — created straight in Stripe, or on a plan since deleted. */
const PRICE_NOT_IN_PLANS = 'price_1SQeCreatedInDashbrd';

/** 2026-06-21T00:00:00Z / 2026-07-21T00:00:00Z — the fixture subscription's billing period. */
const PERIOD_START_EPOCH = 1_782_000_000;
const PERIOD_END_EPOCH = 1_784_592_000;
const PERIOD_END_ISO_DATE = '2026-07-21';

const OCCURRED_AT = new Date('2026-07-14T09:15:00.000Z');

/**
 * The request-scoped price → plan index the service builds from `plans`. Both of a plan's price
 * ids are indexed, and `interval` comes from *which column matched* rather than from
 * `plans.interval` — one row carries a monthly and a yearly price.
 */
const PLAN_MAP: PlanPriceMap = buildPlanPriceMap([
  { code: 'free', name: 'Free', stripePriceIdMonthly: null, stripePriceIdYearly: null },
  { code: 'pro', name: 'Pro', stripePriceIdMonthly: PRICE_PRO_MONTHLY, stripePriceIdYearly: PRICE_PRO_YEARLY },
  {
    code: 'business',
    name: 'Business',
    stripePriceIdMonthly: PRICE_BUSINESS_MONTHLY,
    stripePriceIdYearly: PRICE_BUSINESS_YEARLY,
  },
]);

// --------------------------------------------------------------------------------------------
// The captured fixture (STORY-031 AC: "keep at least one such fixture in the test suite so an
// API-version drift fails a test rather than a page")
// --------------------------------------------------------------------------------------------

/**
 * A `customer.subscription.updated` upgrade — Pro monthly → Business monthly. **Hand-authored**
 * to match the *documented* shape of Stripe API version **`2026-06-24.dahlia`**, the version
 * this repo pins (`STRIPE_API_VERSION` = `Stripe.API_VERSION`, see `billing/stripe.constants.ts`)
 * — it is not a payload captured from a real Stripe webhook delivery, and being hand-authored it
 * is missing fields a real event carries. Stored the way `WebhookService` stores every event,
 * `JSON.stringify(event)`, which is exactly how every fixture below reaches the mapper.
 *
 * Two properties of this API version are what the mapper's derivations rest on, and are what a
 * version drift would silently break:
 *
 *  - the billing period lives on `items.data[].current_period_start/_end`, **not** on the
 *    subscription object (before Basil it was the other way round) — the same field
 *    `WebhookService.onSubscriptionEvent` reads;
 *  - `previous_attributes` sits at `event.data.previous_attributes` and carries only the fields
 *    that moved, here the whole `items` list as it was *before* the upgrade.
 *
 * The `api_version` assertion against `STRIPE_API_VERSION` below is the actual drift guard, not
 * this literal's fidelity to a real payload: it is what fails the moment `stripe` is bumped to a
 * version this literal no longer represents. When it fails, update this literal to the new
 * version's documented shape (or hand-clean a newly captured event onto it) and re-run scenarios
 * 1-7 — do not relax the assertion.
 */
const CAPTURED_UPGRADE_EVENT = {
  id: 'evt_1SQe0StoRy031Upgrade',
  object: 'event',
  api_version: '2026-06-24.dahlia',
  created: 1_782_086_400,
  livemode: false,
  pending_webhooks: 1,
  request: { id: 'req_SQe0StoRy031Up', idempotency_key: null },
  type: 'customer.subscription.updated',
  data: {
    object: {
      id: SUBSCRIPTION_ID,
      object: 'subscription',
      application: null,
      billing_cycle_anchor: PERIOD_START_EPOCH,
      cancel_at: null,
      cancel_at_period_end: false,
      canceled_at: null,
      collection_method: 'charge_automatically',
      created: 1_776_000_000,
      currency: 'usd',
      customer: CUSTOMER_ID,
      default_payment_method: 'pm_1SQe0StoRy031Card',
      description: null,
      discounts: [],
      ended_at: null,
      items: {
        object: 'list',
        data: [
          {
            id: SUBSCRIPTION_ITEM_ID,
            object: 'subscription_item',
            created: 1_776_000_001,
            current_period_end: PERIOD_END_EPOCH,
            current_period_start: PERIOD_START_EPOCH,
            discounts: [],
            metadata: {},
            price: {
              id: PRICE_BUSINESS_MONTHLY,
              object: 'price',
              active: true,
              billing_scheme: 'per_unit',
              created: 1_775_000_000,
              currency: 'usd',
              livemode: false,
              product: 'prod_SQe0Business031',
              recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
              type: 'recurring',
              unit_amount: 2500,
              unit_amount_decimal: '2500',
            },
            quantity: 1,
            subscription: SUBSCRIPTION_ID,
            tax_rates: [],
          },
        ],
        has_more: false,
        total_count: 1,
        url: `/v1/subscription_items?subscription=${SUBSCRIPTION_ID}`,
      },
      latest_invoice: 'in_1SQe0StoRy031Latest',
      livemode: false,
      metadata: { tenantId: TENANT_ID },
      pause_collection: null,
      schedule: null,
      start_date: 1_776_000_000,
      status: 'active',
      trial_end: null,
      trial_start: null,
    },
    previous_attributes: {
      items: {
        object: 'list',
        data: [
          {
            id: SUBSCRIPTION_ITEM_ID,
            object: 'subscription_item',
            created: 1_776_000_001,
            current_period_end: PERIOD_END_EPOCH,
            current_period_start: PERIOD_START_EPOCH,
            discounts: [],
            metadata: {},
            price: {
              id: PRICE_PRO_MONTHLY,
              object: 'price',
              active: true,
              billing_scheme: 'per_unit',
              created: 1_775_000_000,
              currency: 'usd',
              livemode: false,
              product: 'prod_SQe0Pro031',
              recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
              type: 'recurring',
              unit_amount: 1000,
              unit_amount_decimal: '1000',
            },
            quantity: 1,
            subscription: SUBSCRIPTION_ID,
            tax_rates: [],
          },
        ],
        has_more: false,
        total_count: 1,
        url: `/v1/subscription_items?subscription=${SUBSCRIPTION_ID}`,
      },
    },
  },
} as const;

// --------------------------------------------------------------------------------------------
// Fixture builders — same wire shape as the captured event, parameterised
// --------------------------------------------------------------------------------------------

interface SubscriptionFixtureArgs {
  /** `null` builds a subscription with an empty `items.data[]`. */
  priceId?: string | null;
  status?: string;
  cancelAtPeriodEnd?: boolean;
  cancelAt?: number | null;
  periodStart?: number;
  periodEnd?: number;
}

function subscriptionItemObject(priceId: string, periodStart: number, periodEnd: number): Record<string, unknown> {
  return {
    id: SUBSCRIPTION_ITEM_ID,
    object: 'subscription_item',
    created: 1_776_000_001,
    // Dahlia keeps the billing period here, on the item — see the captured fixture's docstring.
    current_period_start: periodStart,
    current_period_end: periodEnd,
    discounts: [],
    metadata: {},
    price: {
      id: priceId,
      object: 'price',
      active: true,
      billing_scheme: 'per_unit',
      currency: 'usd',
      livemode: false,
      product: 'prod_SQe0StoRy031',
      recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
      type: 'recurring',
      unit_amount: 2500,
      unit_amount_decimal: '2500',
    },
    quantity: 1,
    subscription: SUBSCRIPTION_ID,
    tax_rates: [],
  };
}

function subscriptionObject(args: SubscriptionFixtureArgs = {}): Record<string, unknown> {
  const periodStart = args.periodStart ?? PERIOD_START_EPOCH;
  const periodEnd = args.periodEnd ?? PERIOD_END_EPOCH;
  const priceId = args.priceId === undefined ? PRICE_PRO_MONTHLY : args.priceId;

  return {
    id: SUBSCRIPTION_ID,
    object: 'subscription',
    billing_cycle_anchor: periodStart,
    cancel_at: args.cancelAt ?? null,
    cancel_at_period_end: args.cancelAtPeriodEnd ?? false,
    canceled_at: null,
    collection_method: 'charge_automatically',
    created: 1_776_000_000,
    currency: 'usd',
    customer: CUSTOMER_ID,
    discounts: [],
    ended_at: null,
    items: {
      object: 'list',
      data: priceId === null ? [] : [subscriptionItemObject(priceId, periodStart, periodEnd)],
      has_more: false,
      total_count: priceId === null ? 0 : 1,
      url: `/v1/subscription_items?subscription=${SUBSCRIPTION_ID}`,
    },
    latest_invoice: 'in_1SQe0StoRy031Latest',
    livemode: false,
    metadata: { tenantId: TENANT_ID },
    start_date: 1_776_000_000,
    status: args.status ?? 'active',
    trial_end: null,
    trial_start: null,
  };
}

interface InvoiceFixtureArgs {
  amountDue?: number;
  amountPaid?: number;
  currency?: string;
  hostedInvoiceUrl?: string | null;
  number?: string | null;
  status?: string;
}

function invoiceObject(args: InvoiceFixtureArgs = {}): Record<string, unknown> {
  return {
    id: 'in_1SQe0StoRy031Invoice',
    object: 'invoice',
    account_country: 'US',
    amount_due: args.amountDue ?? 2500,
    amount_paid: args.amountPaid ?? 2500,
    amount_remaining: (args.amountDue ?? 2500) - (args.amountPaid ?? 2500),
    attempt_count: 1,
    attempted: true,
    billing_reason: 'subscription_cycle',
    collection_method: 'charge_automatically',
    created: PERIOD_START_EPOCH,
    currency: args.currency ?? 'usd',
    customer: CUSTOMER_ID,
    hosted_invoice_url:
      args.hostedInvoiceUrl === undefined
        ? 'https://invoice.stripe.com/i/acct_1SQe0StoRy031/test_YWNjdF8xU1FlMFN0b1J5MDMx'
        : args.hostedInvoiceUrl,
    invoice_pdf: 'https://pay.stripe.com/invoice/acct_1SQe0StoRy031/test_YWNj/pdf',
    livemode: false,
    number: args.number === undefined ? 'OFFICESYNC-0007' : args.number,
    paid: (args.status ?? 'paid') === 'paid',
    status: args.status ?? 'paid',
    subscription: SUBSCRIPTION_ID,
    total: args.amountDue ?? 2500,
  };
}

function paymentMethodObject(
  card: Record<string, unknown> | null = { brand: 'visa', last4: '4242' },
): Record<string, unknown> {
  return {
    id: 'pm_1SQe0StoRy031Card',
    object: 'payment_method',
    billing_details: { address: null, email: null, name: null, phone: null },
    ...(card === null ? {} : { card: { exp_month: 12, exp_year: 2031, funding: 'credit', ...card } }),
    created: 1_776_000_000,
    customer: CUSTOMER_ID,
    livemode: false,
    type: 'card',
  };
}

let eventSeq = 0;

/**
 * The stored `billing_history.payload`: a whole Stripe event, `JSON.stringify`d, exactly as
 * `WebhookService.handleEvent` writes it. Returning the *string* (not the object) is the point —
 * the column's `$type<Record<string, any>>()` is a compile-time cast the runtime never honors.
 */
function storedEvent(type: string, object: unknown, previousAttributes?: unknown): string {
  eventSeq += 1;
  return JSON.stringify({
    id: `evt_1SQe0StoRy031F${String(eventSeq).padStart(3, '0')}`,
    object: 'event',
    api_version: CAPTURED_UPGRADE_EVENT.api_version,
    created: 1_782_086_400 + eventSeq,
    livemode: false,
    pending_webhooks: 1,
    request: { id: `req_SQe031F${eventSeq}`, idempotency_key: null },
    type,
    data: previousAttributes === undefined ? { object } : { object, previous_attributes: previousAttributes },
  });
}

let rowSeq = 0;

function sourceRow(eventType: string, payload: unknown, overrides: Partial<ActivitySourceRow> = {}): ActivitySourceRow {
  rowSeq += 1;
  return {
    id: `b17c0031-0000-4000-8000-${String(rowSeq).padStart(12, '0')}`,
    occurredAt: OCCURRED_AT,
    eventType,
    stripeEventId: `evt_1SQe0StoRy031R${String(rowSeq).padStart(3, '0')}`,
    payload,
    ...overrides,
  };
}

/** One `billing_history` row → one timeline item, against the fixture plan map. */
function mapStored(eventType: string, payload: unknown, overrides: Partial<ActivitySourceRow> = {}): ActivityItem {
  return mapEventToActivity(sourceRow(eventType, payload, overrides), PLAN_MAP);
}

/**
 * Narrows a `from`/`to` endpoint to a plan reference. Throws (failing the test with a readable
 * message) rather than casting — a `string` or `null` where a plan ref was expected is exactly
 * the bug these assertions exist to catch, and `as` would hide it.
 */
function planRef(endpoint: ActivityEndpoint): ActivityPlanRef {
  if (endpoint === null || typeof endpoint === 'string') {
    throw new Error(`expected an ActivityPlanRef, got ${JSON.stringify(endpoint)}`);
  }
  return endpoint;
}

/**
 * Invariants every item must satisfy whatever the payload did: a kind from the closed set, a
 * non-empty title, the raw event type preserved, and no stringified object or raw JSON payload
 * leaking into a rendered field.
 */
function expectWellFormed(item: ActivityItem, source: ActivitySourceRow): void {
  expect(ACTIVITY_KINDS).toContain(item.kind);
  expect(typeof item.title).toBe('string');
  expect(item.title.length).toBeGreaterThan(0);
  expect(item.id).toBe(source.id);
  expect(item.occurredAt).toBe(source.occurredAt);
  expect(item.eventType).toBe(source.eventType);
  expect(item.stripeEventId).toBe(source.stripeEventId);

  const rendered = JSON.stringify(item);
  expect(rendered).not.toContain('[object Object]');
  // The raw payload string is never assigned onto the response object.
  if (typeof source.payload === 'string' && source.payload.length > 40) {
    expect(rendered).not.toContain(source.payload);
  }
}

// --------------------------------------------------------------------------------------------
// The closed vocabulary + the captured fixture's API version
// --------------------------------------------------------------------------------------------

describe('activity-mapper — vocabulary and captured fixture', () => {
  it('ACTIVITY_KINDS is exactly the closed set the STORY-031 AC names', () => {
    // Pinned here rather than merely "has 11 entries": the DTO validates `?kind=` against this
    // array, so an added or renamed value is an API contract change, not an implementation
    // detail.
    expect([...ACTIVITY_KINDS]).toEqual([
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
    ]);
    expect(new Set(ACTIVITY_KINDS).size).toBe(ACTIVITY_KINDS.length);
  });

  it('the captured fixture is on the Stripe API version the SDK is pinned to — a drift fails here, not on a page', () => {
    // STORY-031 AC. If this fails, `stripe` was upgraded: capture a real event on the new
    // version and replace CAPTURED_UPGRADE_EVENT, then re-run scenarios 1-7. Relaxing this
    // assertion would let a shape change (e.g. the Basil move of current_period_* onto items)
    // reach production as a timeline that quietly stops narrating.
    expect(CAPTURED_UPGRADE_EVENT.api_version).toBe(STRIPE_API_VERSION);
  });

  it('mapEventToActivity actually reads previous_attributes from event.data.previous_attributes, not merely a fixture agreeing with itself', () => {
    // The old version of this test JSON-round-tripped CAPTURED_UPGRADE_EVENT and asserted that
    // the key it was written with is present — a literal confirming its own shape, which passes
    // whether or not the mapper reads that location at all. This proves it through the real
    // derivation instead: moving previous_attributes to a location the mapper does not read must
    // degrade the very same payload to `other` (nothing else about it changed), and reading it
    // from the real location must still derive `plan.changed` — together, the only pair of
    // outcomes that actually pins *this* location, and that fails if the mapper stops reading it.
    const { previous_attributes: displaced, ...dataWithoutPrevious } = CAPTURED_UPGRADE_EVENT.data;
    const misplaced = { ...CAPTURED_UPGRADE_EVENT, data: dataWithoutPrevious, previous_attributes: displaced };

    const misplacedItem = mapEventToActivity(
      sourceRow('customer.subscription.updated', JSON.stringify(misplaced)),
      PLAN_MAP,
    );
    expect(misplacedItem.kind).toBe('other');
    expect(misplacedItem.title).toBe('Subscription updated');

    const realItem = mapEventToActivity(
      sourceRow('customer.subscription.updated', JSON.stringify(CAPTURED_UPGRADE_EVENT)),
      PLAN_MAP,
    );
    expect(realItem.kind).toBe('plan.changed');
  });
});

// --------------------------------------------------------------------------------------------
// Scenario 1 — Upgrade
// --------------------------------------------------------------------------------------------

describe('scenario 1 — upgrade (previous_attributes.items Pro monthly, current items Business monthly)', () => {
  it('derives plan.changed carrying both plan codes and the interval, from the captured fixture', () => {
    const payload = JSON.stringify(CAPTURED_UPGRADE_EVENT);
    const source = sourceRow('customer.subscription.updated', payload);
    const item = mapEventToActivity(source, PLAN_MAP);

    expectWellFormed(item, source);
    expect(item.kind).toBe('plan.changed');
    expect(item.title).toBe('Plan changed');

    expect(planRef(item.from)).toEqual({
      planCode: 'pro',
      planName: 'Pro',
      interval: 'month',
      stripePriceId: PRICE_PRO_MONTHLY,
    });
    expect(planRef(item.to)).toEqual({
      planCode: 'business',
      planName: 'Business',
      interval: 'month',
      stripePriceId: PRICE_BUSINESS_MONTHLY,
    });
    expect(item.detail).toBe('Pro (monthly) → Business (monthly)');

    // A plan change is not an invoice: no money is attached, ever.
    expect(item.amountCents).toBeNull();
    expect(item.currency).toBeNull();
    expect(item.invoiceUrl).toBeNull();
  });

  it('derives the interval from which price column matched, not from plans.interval — a monthly→yearly move reads as yearly', () => {
    // `plans` carries one row per plan with *both* price ids, and `plans.interval` is a single
    // column: reading the interval off the row would report "monthly" for a subscription that
    // bills yearly. This is the assertion that pins the price-column derivation.
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ priceId: PRICE_PRO_YEARLY }), {
      items: {
        object: 'list',
        data: [subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH, PERIOD_END_EPOCH)],
      },
    });

    const item = mapStored('customer.subscription.updated', payload);

    expect(item.kind).toBe('plan.changed');
    expect(planRef(item.from)).toMatchObject({ planCode: 'pro', interval: 'month' });
    expect(planRef(item.to)).toMatchObject({ planCode: 'pro', planName: 'Pro', interval: 'year' });
    expect(item.detail).toBe('Pro (monthly) → Pro (yearly)');
  });

  it('a downgrade is the same derivation in reverse — Business monthly → Pro monthly', () => {
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ priceId: PRICE_PRO_MONTHLY }), {
      items: {
        object: 'list',
        data: [subscriptionItemObject(PRICE_BUSINESS_MONTHLY, PERIOD_START_EPOCH, PERIOD_END_EPOCH)],
      },
    });

    const item = mapStored('customer.subscription.updated', payload);
    expect(item.kind).toBe('plan.changed');
    expect(planRef(item.from).planCode).toBe('business');
    expect(planRef(item.to).planCode).toBe('pro');
  });
});

// --------------------------------------------------------------------------------------------
// Scenario 2 — status transition
// --------------------------------------------------------------------------------------------

describe('scenario 2 — status transition', () => {
  it("previous_attributes.status 'active' + current 'past_due' ⇒ status.changed with both sides", () => {
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ status: 'past_due' }), {
      status: 'active',
    });
    const source = sourceRow('customer.subscription.updated', payload);
    const item = mapEventToActivity(source, PLAN_MAP);

    expectWellFormed(item, source);
    expect(item.kind).toBe('status.changed');
    expect(item.title).toBe('Subscription status changed');
    expect(item.from).toBe('active');
    expect(item.to).toBe('past_due');
    expect(item.detail).toBe('active → past_due');
  });

  it('the recovery back to active is the same derivation, so the timeline reads past_due → active', () => {
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ status: 'active' }), {
      status: 'past_due',
    });
    const item = mapStored('customer.subscription.updated', payload);

    expect(item.kind).toBe('status.changed');
    expect(item.from).toBe('past_due');
    expect(item.to).toBe('active');
  });

  it('a plan change that ALSO recovered the status is reported as the stronger story, plan.changed', () => {
    // One billing_history row is one timeline line, and the mapper's checks are ordered by
    // narrative weight. Pinned so a reordering of that switch is a test failure, not a surprise.
    const payload = storedEvent(
      'customer.subscription.updated',
      subscriptionObject({ priceId: PRICE_BUSINESS_MONTHLY, status: 'active' }),
      {
        status: 'past_due',
        items: {
          object: 'list',
          data: [subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH, PERIOD_END_EPOCH)],
        },
      },
    );

    const item = mapStored('customer.subscription.updated', payload);
    expect(item.kind).toBe('plan.changed');
    expect(planRef(item.from).planCode).toBe('pro');
    expect(planRef(item.to).planCode).toBe('business');
  });

  it('a status key present in previous_attributes but unchanged is not a status change', () => {
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ status: 'past_due' }), {
      status: 'past_due',
    });
    expect(mapStored('customer.subscription.updated', payload).kind).toBe('other');
  });
});

// --------------------------------------------------------------------------------------------
// Scenario 3 — renewal vs change
// --------------------------------------------------------------------------------------------

describe('scenario 3 — renewal vs change', () => {
  it('only current_period_start/end moved (dahlia: on the item) ⇒ renewed, NOT plan.changed', () => {
    const previousStart = PERIOD_START_EPOCH - 2_592_000;
    const previousEnd = PERIOD_START_EPOCH;
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ priceId: PRICE_PRO_MONTHLY }), {
      items: {
        object: 'list',
        data: [subscriptionItemObject(PRICE_PRO_MONTHLY, previousStart, previousEnd)],
      },
      latest_invoice: 'in_1SQe0StoRy031Prev',
    });

    const source = sourceRow('customer.subscription.updated', payload);
    const item = mapEventToActivity(source, PLAN_MAP);

    expectWellFormed(item, source);
    expect(item.kind).toBe('renewed');
    expect(item.kind).not.toBe('plan.changed');
    expect(item.title).toBe('Subscription renewed');
    expect(item.detail).toBe(`Renewed through ${PERIOD_END_ISO_DATE}`);
    expect(item.from).toBeNull();
    expect(item.to).toBeNull();
  });

  it('only current_period_start/end moved (pre-Basil: on the subscription) ⇒ renewed', () => {
    // Rows written by an older API version are still in `billing_history` forever; both shapes
    // must narrate as a renewal or two-year-old history silently degrades to `other`.
    const legacySubscription = {
      ...subscriptionObject({ priceId: PRICE_PRO_MONTHLY }),
      current_period_start: PERIOD_START_EPOCH,
      current_period_end: PERIOD_END_EPOCH,
    };
    const payload = storedEvent('customer.subscription.updated', legacySubscription, {
      current_period_start: PERIOD_START_EPOCH - 2_592_000,
      current_period_end: PERIOD_START_EPOCH,
    });

    const item = mapStored('customer.subscription.updated', payload);
    expect(item.kind).toBe('renewed');
    expect(item.detail).toBe(`Renewed through ${PERIOD_END_ISO_DATE}`);
  });

  it('the inverse: period boundaries AND the plan moved ⇒ plan.changed, NOT renewed', () => {
    // The renewal check is deliberately last, and `previous_attributes.items` is present on both
    // stories — this is the assertion that proves the two are separated by the *price ids*, not
    // by the presence of the key.
    const payload = storedEvent(
      'customer.subscription.updated',
      subscriptionObject({ priceId: PRICE_BUSINESS_MONTHLY }),
      {
        items: {
          object: 'list',
          data: [subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH - 2_592_000, PERIOD_START_EPOCH)],
        },
        current_period_start: PERIOD_START_EPOCH - 2_592_000,
        current_period_end: PERIOD_START_EPOCH,
        latest_invoice: 'in_1SQe0StoRy031Prev',
      },
    );

    const item = mapStored('customer.subscription.updated', payload);
    expect(item.kind).toBe('plan.changed');
    expect(item.kind).not.toBe('renewed');
    expect(planRef(item.from).planCode).toBe('pro');
    expect(planRef(item.to).planCode).toBe('business');
  });

  it('a previous_attributes carrying an unrecognised key alongside the period is NOT claimed as a renewal', () => {
    // Better a generic line than a timeline asserting a renewal that never happened.
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ priceId: PRICE_PRO_MONTHLY }), {
      current_period_start: PERIOD_START_EPOCH - 2_592_000,
      current_period_end: PERIOD_START_EPOCH,
      default_payment_method: 'pm_1SQe0StoRy031Old',
    });

    expect(mapStored('customer.subscription.updated', payload).kind).toBe('other');
  });

  it('an items snapshot whose price could not be compared is NOT claimed as a renewal (regression)', () => {
    // Regression for a real defect this suite found: `previous_attributes.items` is tolerated on
    // a renewal only because the plan-change branch runs first — but that branch needs BOTH
    // price ids, so an unreadable *current* price made it stay silent, and the renewal branch
    // then waved the same `items` key through. The result was "Subscription renewed" narrated
    // over a payload whose plan may well have moved. Unanswered is not the same as unchanged.
    const currentWithUnreadablePrice = {
      id: SUBSCRIPTION_ID,
      object: 'subscription',
      status: 'active',
      items: {
        object: 'list',
        data: [{ id: SUBSCRIPTION_ITEM_ID, price: { object: 'price' }, quantity: 1 }],
      },
    };
    const payload = storedEvent('customer.subscription.updated', currentWithUnreadablePrice, {
      items: {
        object: 'list',
        data: [subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH - 2_592_000, PERIOD_START_EPOCH)],
      },
    });

    const item = mapStored('customer.subscription.updated', payload);
    expect(item.kind).toBe('other');
    expect(item.kind).not.toBe('renewed');
  });

  it('a renewal whose previous items snapshot carries no price at all is still a renewal', () => {
    // The lean shape Stripe actually sends on a cycle roll: only the fields that moved, so the
    // item snapshot has period boundaries and no `price`. The regression fix above must not
    // narrow this away — "previous carries no price id" is a genuine answer, not an open one.
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ priceId: PRICE_PRO_MONTHLY }), {
      items: {
        object: 'list',
        data: [
          {
            id: SUBSCRIPTION_ITEM_ID,
            object: 'subscription_item',
            current_period_start: PERIOD_START_EPOCH - 2_592_000,
            current_period_end: PERIOD_START_EPOCH,
          },
        ],
      },
    });

    expect(mapStored('customer.subscription.updated', payload).kind).toBe('renewed');
  });

  it('an items-only previous_attributes with a realistic full item snapshot but no period movement (e.g. a quantity change) is not a renewal', () => {
    // Stripe's `previous_attributes.items` snapshot always carries the WHOLE previous item —
    // every field, not just the one that changed — so a quantity-only edit still carries period
    // boundaries in the snapshot, holding exactly the values they still hold. This is the
    // realistic shape the original version of this test did not use: it stripped the period
    // fields via `current_period_start: undefined, current_period_end: undefined`, which
    // `JSON.stringify` (the real `storedEvent` path) drops entirely, leaving previous with no
    // period keys at all — a payload Stripe never sends, and one a presence-only check could
    // pass without ever comparing a value.
    const previousItem = {
      ...subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH, PERIOD_END_EPOCH),
      quantity: 2,
    };
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ priceId: PRICE_PRO_MONTHLY }), {
      items: { object: 'list', data: [previousItem] },
    });

    expect(mapStored('customer.subscription.updated', payload).kind).not.toBe('renewed');
  });

  it('previous items byte-identical to current (nothing actually changed) is not a renewal', () => {
    const identicalItem = subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH, PERIOD_END_EPOCH);
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ priceId: PRICE_PRO_MONTHLY }), {
      items: { object: 'list', data: [identicalItem] },
    });

    expect(mapStored('customer.subscription.updated', payload).kind).not.toBe('renewed');
  });

  // The two "period boundaries genuinely moved" scenarios — at the item level (dahlia) and at
  // the subscription level (pre-Basil) — are the first two tests of this describe block, above;
  // both already assert `kind: 'renewed'` against realistic full snapshots.

  it('period present in previous_attributes.items but the current object is unreadable is not a fabricated renewal', () => {
    // `data.object` is a bare id string here — Stripe never sends this, but it is the shape a
    // webhook payload that failed to expand, or was otherwise mangled in transit, can arrive in.
    // With the current side unreadable, the price comparison this renewal tolerance rests on
    // (`isRenewalOnly`'s `itemsTolerated`) cannot rule out a plan change, so the previous item's
    // period boundaries must not be waved through as evidence of a renewal.
    const previousItem = subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH - 2_592_000, PERIOD_START_EPOCH);
    const payload = storedEvent('customer.subscription.updated', SUBSCRIPTION_ID, {
      items: { object: 'list', data: [previousItem] },
    });

    const item = mapStored('customer.subscription.updated', payload);
    expect(item.kind).not.toBe('renewed');
    expect(item.kind).toBe('other');
  });

  it('a previous item list with more items than the current one is not a renewal', () => {
    // Positional pairing means index 1 of `previous` has no counterpart in `current` — that is
    // the item list itself changing, not a period rolling over, even though index 0 alone (with
    // its period boundaries byte-identical to current) would read as a clean, unmoved match.
    const previousExtraItem = {
      ...subscriptionItemObject(PRICE_BUSINESS_MONTHLY, PERIOD_START_EPOCH - 2_592_000, PERIOD_START_EPOCH),
      id: 'si_TQe0StoRy031Extra',
    };
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ priceId: PRICE_PRO_MONTHLY }), {
      items: {
        object: 'list',
        data: [subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH, PERIOD_END_EPOCH), previousExtraItem],
      },
    });

    expect(mapStored('customer.subscription.updated', payload).kind).not.toBe('renewed');
  });
});

// --------------------------------------------------------------------------------------------
// Scenario 4 — cancel scheduled / reverted
// --------------------------------------------------------------------------------------------

describe('scenario 4 — cancel scheduled / reverted', () => {
  it('cancel_at_period_end false → true ⇒ cancel_scheduled, carrying the end date', () => {
    const payload = storedEvent(
      'customer.subscription.updated',
      subscriptionObject({ cancelAtPeriodEnd: true, cancelAt: PERIOD_END_EPOCH }),
      { cancel_at: null, cancel_at_period_end: false },
    );

    const source = sourceRow('customer.subscription.updated', payload);
    const item = mapEventToActivity(source, PLAN_MAP);

    expectWellFormed(item, source);
    expect(item.kind).toBe('cancel_scheduled');
    expect(item.title).toBe('Cancellation scheduled');
    expect(item.detail).toBe(`Ends ${PERIOD_END_ISO_DATE}`);
    // The direction of the flip is the whole difference between the two kinds; from/to would
    // add nothing renderable.
    expect(item.from).toBeNull();
    expect(item.to).toBeNull();
  });

  it('cancel_at_period_end true → false ⇒ cancel_reverted', () => {
    const payload = storedEvent(
      'customer.subscription.updated',
      subscriptionObject({ cancelAtPeriodEnd: false, cancelAt: null }),
      { cancel_at: PERIOD_END_EPOCH, cancel_at_period_end: true },
    );

    const item = mapStored('customer.subscription.updated', payload);
    expect(item.kind).toBe('cancel_reverted');
    expect(item.title).toBe('Cancellation reverted');
    expect(item.detail).toBe('The subscription will renew again');
    expect(item.from).toBeNull();
    expect(item.to).toBeNull();
  });

  it('falls back to the period end when cancel_at is absent', () => {
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ cancelAtPeriodEnd: true }), {
      cancel_at_period_end: false,
    });

    expect(mapStored('customer.subscription.updated', payload).detail).toBe(`Ends ${PERIOD_END_ISO_DATE}`);
  });

  it('says so in words when neither cancel_at nor a period end can be read', () => {
    const bare = { id: SUBSCRIPTION_ID, object: 'subscription', cancel_at_period_end: true, status: 'active' };
    const payload = storedEvent('customer.subscription.updated', bare, { cancel_at_period_end: false });

    const item = mapStored('customer.subscription.updated', payload);
    expect(item.kind).toBe('cancel_scheduled');
    expect(item.detail).toBe('Ends at the end of the current period');
  });

  it('an absurd cancel_at never throws a RangeError out of Date#toISOString', () => {
    // `new Date(1e300 * 1000).toISOString()` throws — the mapper must clamp, not crash a page.
    for (const cancelAt of [1e300, -1e300, 8.64e12 + 1, Number.MAX_SAFE_INTEGER]) {
      const payload = storedEvent(
        'customer.subscription.updated',
        { id: SUBSCRIPTION_ID, object: 'subscription', cancel_at: cancelAt, cancel_at_period_end: true },
        { cancel_at_period_end: false },
      );

      const item = mapStored('customer.subscription.updated', payload);
      expect(item.kind).toBe('cancel_scheduled');
      expect(typeof item.detail).toBe('string');
    }
  });
});

// --------------------------------------------------------------------------------------------
// Scenario 5 — invoice events
// --------------------------------------------------------------------------------------------

describe('scenario 5 — invoice events', () => {
  it('invoice.paid carries amountCents, an upper-cased currency and the hosted invoice URL', () => {
    const payload = storedEvent(
      'invoice.paid',
      invoiceObject({ amountDue: 2500, amountPaid: 2500, currency: 'usd', status: 'paid' }),
    );
    const source = sourceRow('invoice.paid', payload);
    const item = mapEventToActivity(source, PLAN_MAP);

    expectWellFormed(item, source);
    expect(item.kind).toBe('invoice.paid');
    expect(item.title).toBe('Invoice paid');
    expect(item.detail).toBe('Invoice OFFICESYNC-0007');
    expect(item.amountCents).toBe(2500);
    expect(item.currency).toBe('USD');
    expect(item.invoiceUrl).toBe('https://invoice.stripe.com/i/acct_1SQe0StoRy031/test_YWNjdF8xU1FlMFN0b1J5MDMx');
    expect(item.from).toBeNull();
    expect(item.to).toBeNull();
  });

  it('invoice.payment_failed carries the amount that failed and its currency', () => {
    const payload = storedEvent(
      'invoice.payment_failed',
      invoiceObject({ amountDue: 9900, amountPaid: 0, currency: 'eur', status: 'open', number: 'OFFICESYNC-0011' }),
    );

    const item = mapStored('invoice.payment_failed', payload);
    expect(item.kind).toBe('invoice.payment_failed');
    expect(item.title).toBe('Invoice payment failed');
    expect(item.detail).toBe('Invoice OFFICESYNC-0011');
    // `amount_due` wins over `amount_paid` (which is 0 on a failure) — the shared
    // billing-events helper decides this, so the monitor and the timeline cannot disagree.
    expect(item.amountCents).toBe(9900);
    expect(item.currency).toBe('EUR');
  });

  it('a zero-amount invoice reports 0, not null — nullish coalescing must not swallow it', () => {
    const payload = storedEvent('invoice.paid', invoiceObject({ amountDue: 0, amountPaid: 0 }));
    expect(mapStored('invoice.paid', payload).amountCents).toBe(0);
  });

  it('invoiceUrl is null when the invoice carries no hosted URL, and detail is null with no number', () => {
    const payload = storedEvent('invoice.paid', invoiceObject({ hostedInvoiceUrl: null, number: null }));
    const item = mapStored('invoice.paid', payload);

    expect(item.kind).toBe('invoice.paid');
    expect(item.invoiceUrl).toBeNull();
    expect(item.detail).toBeNull();
    expect(item.amountCents).toBe(2500);
  });

  it('invoice.created and invoice.finalized stay `other` but still carry their money', () => {
    for (const eventType of ['invoice.created', 'invoice.finalized']) {
      const payload = storedEvent(eventType, invoiceObject({ amountDue: 1234, currency: 'gbp' }));
      const item = mapStored(eventType, payload);

      expect(item.kind).toBe('other');
      expect(item.amountCents).toBe(1234);
      expect(item.currency).toBe('GBP');
    }
  });

  it('a subscription event never carries money, even though its object has a currency field', () => {
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ status: 'past_due' }), {
      status: 'active',
    });
    const item = mapStored('customer.subscription.updated', payload);

    expect(item.amountCents).toBeNull();
    expect(item.currency).toBeNull();
    expect(item.invoiceUrl).toBeNull();
  });
});

// --------------------------------------------------------------------------------------------
// Scenario 6 — unknown price id
// --------------------------------------------------------------------------------------------

describe('scenario 6 — unknown price id', () => {
  it('a price id no plans row claims yields planCode null plus the raw price id, without throwing', () => {
    const payload = storedEvent('customer.subscription.updated', subscriptionObject({ priceId: PRICE_NOT_IN_PLANS }), {
      items: {
        object: 'list',
        data: [subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH, PERIOD_END_EPOCH)],
      },
    });

    const source = sourceRow('customer.subscription.updated', payload);
    const item = mapEventToActivity(source, PLAN_MAP);

    expectWellFormed(item, source);
    expect(item.kind).toBe('plan.changed');
    expect(planRef(item.from)).toEqual({
      planCode: 'pro',
      planName: 'Pro',
      interval: 'month',
      stripePriceId: PRICE_PRO_MONTHLY,
    });
    expect(planRef(item.to)).toEqual({
      planCode: null,
      planName: null,
      interval: null,
      stripePriceId: PRICE_NOT_IN_PLANS,
    });
    // The label falls back to the bare price id rather than rendering "null".
    expect(item.detail).toBe(`Pro (monthly) → ${PRICE_NOT_IN_PLANS}`);
  });

  it('an unknown price on customer.subscription.created still narrates the start', () => {
    const payload = storedEvent('customer.subscription.created', subscriptionObject({ priceId: PRICE_NOT_IN_PLANS }));
    const item = mapStored('customer.subscription.created', payload);

    expect(item.kind).toBe('subscription.started');
    expect(planRef(item.to)).toMatchObject({ planCode: null, stripePriceId: PRICE_NOT_IN_PLANS });
    expect(item.detail).toBe(`Started on ${PRICE_NOT_IN_PLANS}`);
  });

  it('resolvePlanRef returns null only when there is no price id at all', () => {
    expect(resolvePlanRef(null, PLAN_MAP)).toBeNull();
    expect(resolvePlanRef(PRICE_NOT_IN_PLANS, PLAN_MAP)).toEqual({
      planCode: null,
      planName: null,
      interval: null,
      stripePriceId: PRICE_NOT_IN_PLANS,
    });
    expect(resolvePlanRef(PRICE_BUSINESS_YEARLY, PLAN_MAP)).toEqual({
      planCode: 'business',
      planName: 'Business',
      interval: 'year',
      stripePriceId: PRICE_BUSINESS_YEARLY,
    });
  });

  it('an empty plan map degrades every side to the raw price id rather than throwing', () => {
    const emptyMap = buildPlanPriceMap([]);
    const payload = JSON.stringify(CAPTURED_UPGRADE_EVENT);
    const item = mapEventToActivity(sourceRow('customer.subscription.updated', payload), emptyMap);

    expect(item.kind).toBe('plan.changed');
    expect(planRef(item.from).planCode).toBeNull();
    expect(planRef(item.to).planCode).toBeNull();
    expect(planRef(item.to).stripePriceId).toBe(PRICE_BUSINESS_MONTHLY);
  });
});

// --------------------------------------------------------------------------------------------
// Scenario 7 — malformed payloads
// --------------------------------------------------------------------------------------------

describe('scenario 7 — malformed payloads never throw', () => {
  /**
   * Every unreadable form the `text` column can actually hold. `customer.subscription.updated`
   * is the event type used throughout: it is the most common row in `billing_history` and the
   * one whose whole narrative lives in the payload, so an unreadable payload leaves nothing to
   * say and every case must land on `other`.
   */
  const unreadablePayloads: Array<[string, unknown]> = [
    ['non-JSON text', 'not json'],
    ['a NULL column', null],
    ['undefined', undefined],
    ['a truncated JSON string', '{"id":"evt_1SQe0","object":"event","data":{"object":{"id":"sub_1","ite'],
    ['an empty string', ''],
    ['an empty JSON object', '{}'],
    ['a JSON array', '[{"id":"evt_1SQe0"}]'],
    ['an empty JSON array', '[]'],
    ['a JSON number', '42'],
    ['a JSON string scalar', '"customer.subscription.updated"'],
    ['a JSON null literal', 'null'],
    ['a JSON boolean', 'true'],
    ['whitespace only', '   '],
    ['an HTML error page the column somehow caught', '<!doctype html><html><body>502</body></html>'],
  ];

  it.each(unreadablePayloads)('%s ⇒ kind: other, no throw', (_label, payload) => {
    const source = sourceRow('customer.subscription.updated', payload);

    let item: ActivityItem | undefined;
    expect(() => {
      item = mapEventToActivity(source, PLAN_MAP);
    }).not.toThrow();

    expect(item).toBeDefined();
    if (!item) return;
    expectWellFormed(item, source);
    expect(item.kind).toBe('other');
    expect(item.from).toBeNull();
    expect(item.to).toBeNull();
    expect(item.amountCents).toBeNull();
    expect(item.currency).toBeNull();
    expect(item.invoiceUrl).toBeNull();
  });

  it('a payload that cannot be parsed at all uses the raw eventType as its title (STORY-031 AC)', () => {
    // Distinct from `'{}'`, which *is* a readable object: there the event type is still known to
    // the switch, so the friendlier "Subscription updated" title applies.
    for (const payload of ['not json', null, '{"id":"evt_1","data":{"obj']) {
      const item = mapStored('some.unhandled.stripe.event', payload);
      expect(item.kind).toBe('other');
      expect(item.title).toBe('some.unhandled.stripe.event');
    }

    expect(mapStored('customer.subscription.updated', '{}').title).toBe('Subscription updated');
  });

  it('an unreadable payload on an invoice event never reports money — a truncated invoice.paid is not a $0 payment', () => {
    for (const payload of ['not json', null, '', '[]']) {
      const item = mapStored('invoice.paid', payload);
      expect(item.kind).toBe('other');
      expect(item.amountCents).toBeNull();
      expect(item.currency).toBeNull();
      expect(item.invoiceUrl).toBeNull();
    }
  });

  it('coerceEventPayload accepts an already-parsed object, so a driver that ever returns jsonb still works', () => {
    const parsed: unknown = JSON.parse(JSON.stringify(CAPTURED_UPGRADE_EVENT));
    const item = mapEventToActivity(sourceRow('customer.subscription.updated', parsed), PLAN_MAP);
    expect(item.kind).toBe('plan.changed');

    expect(coerceEventPayload('{"a":1}')).toEqual({ a: 1 });
    expect(coerceEventPayload({ a: 1 })).toEqual({ a: 1 });
    expect(coerceEventPayload('not json')).toBeNull();
    expect(coerceEventPayload('')).toBeNull();
    expect(coerceEventPayload(null)).toBeNull();
    expect(coerceEventPayload(undefined)).toBeNull();
    expect(coerceEventPayload([1, 2, 3])).toBeNull();
    expect(coerceEventPayload('[1,2,3]')).toBeNull();
    expect(coerceEventPayload(42)).toBeNull();
    expect(coerceEventPayload('42')).toBeNull();
  });
});

// --------------------------------------------------------------------------------------------
// Adversarial payload shapes the story does not name but the mapper must survive
// --------------------------------------------------------------------------------------------

describe('adversarial payload shapes', () => {
  it('data present but object missing — no throw; the side that IS known is still reported', () => {
    const payload = JSON.stringify({
      id: 'evt_1SQe0StoRy031Adv1',
      object: 'event',
      type: 'customer.subscription.updated',
      data: { previous_attributes: { status: 'active' } },
    });

    const source = sourceRow('customer.subscription.updated', payload);
    const item = mapEventToActivity(source, PLAN_MAP);

    expectWellFormed(item, source);
    // `from` is real knowledge; `to` is honestly null rather than invented.
    expect(item.kind).toBe('status.changed');
    expect(item.from).toBe('active');
    expect(item.to).toBeNull();
    expect(item.detail).toBe('active → unknown');
  });

  it('data.object present but not an object (a bare id string) — no throw', () => {
    const payload = JSON.stringify({
      id: 'evt_1SQe0StoRy031Adv2',
      object: 'event',
      type: 'customer.subscription.updated',
      data: { object: SUBSCRIPTION_ID, previous_attributes: {} },
    });

    const item = mapStored('customer.subscription.updated', payload);
    expect(item.kind).toBe('other');
    expect(item.title).toBe('Subscription updated');
  });

  it('data missing entirely — no throw, degrades to other', () => {
    const payload = JSON.stringify({ id: 'evt_1SQe0StoRy031Adv3', object: 'event', type: 'invoice.paid' });
    const item = mapStored('invoice.paid', payload);

    expect(item.amountCents).toBeNull();
    expect(item.currency).toBeNull();
    expect(item.invoiceUrl).toBeNull();
  });

  it('items present but items.data missing — no throw, no invented plan change', () => {
    const object = {
      id: SUBSCRIPTION_ID,
      object: 'subscription',
      status: 'active',
      cancel_at_period_end: false,
      items: { object: 'list', has_more: false, url: '/v1/subscription_items' },
    };
    const payload = storedEvent('customer.subscription.updated', object, { items: { object: 'list' } });

    const source = sourceRow('customer.subscription.updated', payload);
    const item = mapEventToActivity(source, PLAN_MAP);

    expectWellFormed(item, source);
    expect(item.kind).toBe('other');
    expect(item.from).toBeNull();
    expect(item.to).toBeNull();
  });

  it('items.data holding non-objects (nulls, strings, numbers) — no throw', () => {
    const object = {
      id: SUBSCRIPTION_ID,
      object: 'subscription',
      status: 'active',
      items: { object: 'list', data: [null, 'si_broken', 7, { price: { id: PRICE_BUSINESS_MONTHLY } }] },
    };
    const payload = storedEvent('customer.subscription.created', object);

    const item = mapStored('customer.subscription.created', payload);
    expect(item.kind).toBe('subscription.started');
    // The one readable entry still resolves.
    expect(planRef(item.to).planCode).toBe('business');
  });

  it('previous_attributes present but empty ⇒ other, never an invented renewal', () => {
    const payload = storedEvent('customer.subscription.updated', subscriptionObject(), {});
    const item = mapStored('customer.subscription.updated', payload);

    expect(item.kind).toBe('other');
    expect(item.title).toBe('Subscription updated');
  });

  it('previous_attributes present but not an object ⇒ other', () => {
    for (const previous of ['active', 42, ['status'], null]) {
      const payload = storedEvent('customer.subscription.updated', subscriptionObject(), previous);
      expect(mapStored('customer.subscription.updated', payload).kind).toBe('other');
    }
  });

  it('a price id that is an object rather than a string — no throw, no "[object Object]" in the output', () => {
    const object = {
      id: SUBSCRIPTION_ID,
      object: 'subscription',
      status: 'active',
      items: {
        object: 'list',
        data: [{ id: SUBSCRIPTION_ITEM_ID, price: { id: { nested: true }, object: 'price' }, quantity: 1 }],
      },
    };
    const payload = storedEvent('customer.subscription.updated', object, {
      items: {
        object: 'list',
        data: [subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH, PERIOD_END_EPOCH)],
      },
    });

    const source = sourceRow('customer.subscription.updated', payload);
    const item = mapEventToActivity(source, PLAN_MAP);

    expectWellFormed(item, source);
    // Both sides must be known before a plan change is claimed; only the previous one is.
    expect(item.kind).toBe('other');
    expect(item.from).toBeNull();
    expect(item.to).toBeNull();
  });

  it('a price given as a bare string id (expand-less payload) still resolves', () => {
    const object = {
      id: SUBSCRIPTION_ID,
      object: 'subscription',
      status: 'active',
      items: { object: 'list', data: [{ id: SUBSCRIPTION_ITEM_ID, price: PRICE_BUSINESS_YEARLY, quantity: 1 }] },
    };
    const payload = storedEvent('customer.subscription.created', object);

    const item = mapStored('customer.subscription.created', payload);
    expect(planRef(item.to)).toMatchObject({ planCode: 'business', interval: 'year' });
  });

  it('a legacy top-level `plan` object (pre-items payloads) still resolves', () => {
    const object = {
      id: SUBSCRIPTION_ID,
      object: 'subscription',
      status: 'active',
      plan: { id: PRICE_PRO_MONTHLY, object: 'plan', interval: 'month' },
    };
    const payload = storedEvent('customer.subscription.deleted', object);

    const item = mapStored('customer.subscription.deleted', payload);
    expect(item.kind).toBe('subscription.canceled');
    expect(planRef(item.from)).toMatchObject({ planCode: 'pro', interval: 'month' });
    expect(item.to).toBeNull();
  });

  it('a deeply nested payload with prototype-looking keys is handled as plain data', () => {
    const payload =
      '{"__proto__":{"polluted":true},"constructor":{"x":1},"data":{"object":{"status":"past_due"},"previous_attributes":{"status":"active"}}}';
    const item = mapStored('customer.subscription.updated', payload);

    expect(item.kind).toBe('status.changed');
    expect(item.from).toBe('active');
    expect(item.to).toBe('past_due');
    // JSON.parse does not walk __proto__ into the prototype chain; assert nothing leaked.
    const probe: Record<string, unknown> = {};
    expect(probe.polluted).toBeUndefined();
  });
});

// --------------------------------------------------------------------------------------------
// The rest of the switch — one line per WebhookService.handleEvent case
// --------------------------------------------------------------------------------------------

describe('the switch mirrors WebhookService.handleEvent', () => {
  it('customer.subscription.created ⇒ subscription.started with the plan it started on', () => {
    const payload = storedEvent('customer.subscription.created', subscriptionObject({ priceId: PRICE_PRO_MONTHLY }));
    const item = mapStored('customer.subscription.created', payload);

    expect(item.kind).toBe('subscription.started');
    expect(item.title).toBe('Subscription started');
    expect(item.from).toBeNull();
    expect(planRef(item.to)).toMatchObject({ planCode: 'pro', planName: 'Pro', interval: 'month' });
    expect(item.detail).toBe('Started on Pro (monthly)');
  });

  it('customer.subscription.deleted ⇒ subscription.canceled with from set and to null', () => {
    const payload = storedEvent(
      'customer.subscription.deleted',
      subscriptionObject({ priceId: PRICE_BUSINESS_YEARLY }),
    );
    const item = mapStored('customer.subscription.deleted', payload);

    expect(item.kind).toBe('subscription.canceled');
    expect(item.title).toBe('Subscription canceled');
    expect(planRef(item.from)).toMatchObject({ planCode: 'business', interval: 'year' });
    expect(item.to).toBeNull();
    expect(item.detail).toBe('Canceled Business (yearly)');
  });

  it('checkout.session.completed is deliberately `other`, not a second "subscription started" line', () => {
    // Stripe sends it alongside customer.subscription.created for the same signup.
    const payload = storedEvent('checkout.session.completed', {
      id: 'cs_test_SQe0StoRy031',
      object: 'checkout.session',
      client_reference_id: TENANT_ID,
      customer: CUSTOMER_ID,
      mode: 'subscription',
      status: 'complete',
      subscription: SUBSCRIPTION_ID,
    });

    const item = mapStored('checkout.session.completed', payload);
    expect(item.kind).toBe('other');
    expect(item.title).toBe('Checkout completed');
  });

  it.each([
    ['payment_method.attached', 'Payment method attached'],
    ['payment_method.detached', 'Payment method removed'],
    ['payment_method.updated', 'Payment method updated'],
  ])('%s ⇒ card.changed titled "%s"', (eventType, title) => {
    const payload = storedEvent(eventType, paymentMethodObject());
    const item = mapStored(eventType, payload);

    expect(item.kind).toBe('card.changed');
    expect(item.title).toBe(title);
    expect(item.detail).toBe('visa ending 4242');
  });

  it('card.changed degrades its detail rather than rendering half a sentence', () => {
    const cases: Array<[Record<string, unknown> | null, string | null]> = [
      [{ brand: 'mastercard', last4: '5555' }, 'mastercard ending 5555'],
      [{ last4: '4242' }, 'Card ending 4242'],
      [{ brand: 'amex' }, 'amex'],
      [{}, null],
      [null, null],
    ];

    for (const [card, expected] of cases) {
      const payload = storedEvent('payment_method.attached', paymentMethodObject(card));
      expect(mapStored('payment_method.attached', payload).detail).toBe(expected);
    }
  });

  it('an event type WebhookService has no case for is still returned, titled with the raw type', () => {
    // STORY-031 AC: the feed is one-for-one with billing_history; the API never drops history.
    for (const eventType of [
      'charge.refunded',
      'customer.updated',
      'invoice.marked_uncollectible',
      'radar.early_fraud_warning.created',
    ]) {
      const payload = storedEvent(eventType, { id: 'obj_1SQe0', object: 'thing' });
      const item = mapStored(eventType, payload);

      expect(item.kind).toBe('other');
      expect(item.title).toBe(eventType);
      expect(item.eventType).toBe(eventType);
    }
  });
});

// --------------------------------------------------------------------------------------------
// buildPlanPriceMap
// --------------------------------------------------------------------------------------------

describe('buildPlanPriceMap', () => {
  it('indexes both price ids of a plan and derives the interval from the column that matched', () => {
    const map = buildPlanPriceMap([
      { code: 'pro', name: 'Pro', stripePriceIdMonthly: PRICE_PRO_MONTHLY, stripePriceIdYearly: PRICE_PRO_YEARLY },
    ]);

    expect(map.get(PRICE_PRO_MONTHLY)).toEqual({ planCode: 'pro', planName: 'Pro', interval: 'month' });
    expect(map.get(PRICE_PRO_YEARLY)).toEqual({ planCode: 'pro', planName: 'Pro', interval: 'year' });
    expect(map.size).toBe(2);
  });

  it('skips null price ids — a Free plan contributes nothing and never claims a null key', () => {
    const map = buildPlanPriceMap([
      { code: 'free', name: 'Free', stripePriceIdMonthly: null, stripePriceIdYearly: null },
    ]);
    expect(map.size).toBe(0);
  });

  it('the first row claiming a price id wins, so the caller decides precedence by ordering', () => {
    // The service orders live plans before soft-deleted ones for exactly this reason.
    const map = buildPlanPriceMap([
      { code: 'pro', name: 'Pro (current)', stripePriceIdMonthly: PRICE_PRO_MONTHLY, stripePriceIdYearly: null },
      { code: 'pro-legacy', name: 'Pro (retired)', stripePriceIdMonthly: PRICE_PRO_MONTHLY, stripePriceIdYearly: null },
    ]);

    expect(map.get(PRICE_PRO_MONTHLY)).toEqual({ planCode: 'pro', planName: 'Pro (current)', interval: 'month' });
  });

  it("a price id shared between one plan's monthly and another's yearly column keeps the first claim", () => {
    const shared = 'price_1SQeSharedAcrossPlans';
    const map = buildPlanPriceMap([
      { code: 'a', name: 'A', stripePriceIdMonthly: shared, stripePriceIdYearly: null },
      { code: 'b', name: 'B', stripePriceIdMonthly: null, stripePriceIdYearly: shared },
    ]);

    expect(map.get(shared)).toEqual({ planCode: 'a', planName: 'A', interval: 'month' });
  });

  it('an empty catalog is a valid, empty map', () => {
    expect(buildPlanPriceMap([]).size).toBe(0);
  });
});

// --------------------------------------------------------------------------------------------
// candidateEventTypesForKinds — the inverse of the switch, and what the filtered query rests on
// --------------------------------------------------------------------------------------------

describe('candidateEventTypesForKinds', () => {
  it('narrows a single kind to the Stripe types that can produce it', () => {
    expect(candidateEventTypesForKinds(['plan.changed'])).toEqual(['customer.subscription.updated']);
    expect(candidateEventTypesForKinds(['subscription.started'])).toEqual(['customer.subscription.created']);
    expect(candidateEventTypesForKinds(['subscription.canceled'])).toEqual(['customer.subscription.deleted']);
    expect(candidateEventTypesForKinds(['invoice.paid'])).toEqual(['invoice.paid']);
    expect(candidateEventTypesForKinds(['invoice.payment_failed'])).toEqual(['invoice.payment_failed']);
    expect(candidateEventTypesForKinds(['card.changed'])?.sort()).toEqual(
      ['payment_method.attached', 'payment_method.detached', 'payment_method.updated'].sort(),
    );
  });

  it('deduplicates the five kinds that all come out of customer.subscription.updated', () => {
    const kinds: ActivityKind[] = ['plan.changed', 'status.changed', 'renewed', 'cancel_scheduled', 'cancel_reverted'];
    expect(candidateEventTypesForKinds(kinds)).toEqual(['customer.subscription.updated']);
  });

  it('returns null for `other`, alone or mixed in — it is the open complement and cannot be narrowed', () => {
    // If this ever returned a list, a `?kind=other` request would silently drop every unmapped
    // Stripe type from the feed.
    expect(candidateEventTypesForKinds(['other'])).toBeNull();
    expect(candidateEventTypesForKinds(['other', 'plan.changed'])).toBeNull();
    expect(candidateEventTypesForKinds(['invoice.paid', 'other'])).toBeNull();
  });

  it('returns null for an empty request', () => {
    expect(candidateEventTypesForKinds([])).toBeNull();
  });

  it('every kind this suite can derive is reachable from its own candidate event types', () => {
    // The invariant the whole `kind` filter depends on: if a (kind, event_type) pair the mapper
    // really emits is missing from EVENT_TYPES_BY_KIND, the SQL narrowing drops rows the filter
    // should have returned — an empty page instead of an error. Each pair below is produced by
    // a fixture asserted in the scenarios above.
    const derivable: Array<[ActivityKind, ActivitySourceRow]> = [
      [
        'subscription.started',
        sourceRow('customer.subscription.created', storedEvent('customer.subscription.created', subscriptionObject())),
      ],
      ['plan.changed', sourceRow('customer.subscription.updated', JSON.stringify(CAPTURED_UPGRADE_EVENT))],
      [
        'status.changed',
        sourceRow(
          'customer.subscription.updated',
          storedEvent('customer.subscription.updated', subscriptionObject({ status: 'past_due' }), {
            status: 'active',
          }),
        ),
      ],
      [
        'renewed',
        sourceRow(
          'customer.subscription.updated',
          storedEvent('customer.subscription.updated', subscriptionObject(), {
            items: {
              object: 'list',
              data: [subscriptionItemObject(PRICE_PRO_MONTHLY, PERIOD_START_EPOCH - 2_592_000, PERIOD_START_EPOCH)],
            },
          }),
        ),
      ],
      [
        'cancel_scheduled',
        sourceRow(
          'customer.subscription.updated',
          storedEvent('customer.subscription.updated', subscriptionObject({ cancelAtPeriodEnd: true }), {
            cancel_at_period_end: false,
          }),
        ),
      ],
      [
        'cancel_reverted',
        sourceRow(
          'customer.subscription.updated',
          storedEvent('customer.subscription.updated', subscriptionObject({ cancelAtPeriodEnd: false }), {
            cancel_at_period_end: true,
          }),
        ),
      ],
      [
        'subscription.canceled',
        sourceRow('customer.subscription.deleted', storedEvent('customer.subscription.deleted', subscriptionObject())),
      ],
      ['invoice.paid', sourceRow('invoice.paid', storedEvent('invoice.paid', invoiceObject()))],
      [
        'invoice.payment_failed',
        sourceRow(
          'invoice.payment_failed',
          storedEvent('invoice.payment_failed', invoiceObject({ amountPaid: 0, status: 'open' })),
        ),
      ],
      [
        'card.changed',
        sourceRow('payment_method.attached', storedEvent('payment_method.attached', paymentMethodObject())),
      ],
    ];

    const covered = new Set<ActivityKind>();
    for (const [expectedKind, source] of derivable) {
      const item = mapEventToActivity(source, PLAN_MAP);
      expect(item.kind).toBe(expectedKind);

      const candidates = candidateEventTypesForKinds([item.kind]);
      expect(candidates).not.toBeNull();
      expect(candidates ?? []).toContain(item.eventType);
      covered.add(item.kind);
    }

    // Every kind but the open `other` complement is exercised above.
    expect([...covered].sort()).toEqual(ACTIVITY_KINDS.filter((kind) => kind !== 'other').sort());
  });
});
