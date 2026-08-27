import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import Stripe from 'stripe';
import { eq } from 'drizzle-orm';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { STRIPE_CLIENT } from './stripe.constants';
import { subscriptions } from './schema/billing.schema';
import { BillingService } from './billing.service';

/**
 * Subscription statuses Stripe still treats as billable. A customer holding one
 * of these must never be sent through Checkout again: `checkout.sessions.create`
 * in `mode: 'subscription'` always *creates* a subscription, so a second pass
 * leaves the customer paying for two (EPIC-07, STORY-040).
 *
 * `incomplete` is deliberately excluded. It means the first payment never
 * succeeded, nothing has been charged, and Stripe expires the subscription on
 * its own after 23 hours — counting it as live would lock a customer out of
 * retrying the purchase that had just failed, which is the false-positive half
 * of this guard (EPIC-07, R-18).
 */
const LIVE_SUBSCRIPTION_STATUSES = new Set<Stripe.Subscription.Status>([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'paused',
]);

/**
 * StripeService (EPIC-04)
 *
 * Thin wrapper around the Stripe SDK for the operations the billing flows
 * need: resolving/creating the tenant's Stripe Customer, and minting Checkout
 * / Billing Portal session URLs. Webhook event handling lives in
 * WebhookService — this service only ever makes outbound Stripe calls.
 */
@Injectable()
export class StripeService {
  constructor(
    @Inject(STRIPE_CLIENT) private readonly stripe: Stripe,
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly config: ConfigService,
    private readonly billingService: BillingService,
    private readonly logger: Logger,
  ) {}

  /**
   * The tenant's Stripe Customer id, creating both the Customer and the
   * `subscriptions` row (on the Free plan) if neither exists yet. Persists the
   * id back onto `subscriptions.stripeCustomerId` so future calls are a
   * straight read.
   */
  async getOrCreateCustomer(tenantId: string, tx?: DbTransaction): Promise<string> {
    const executor: DbExecutor = tx ?? this.db;

    let subscription = await executor.query.subscriptions.findFirst({
      where: eq(subscriptions.tenantId, tenantId),
    });

    if (!subscription) {
      // No subscription row yet (shouldn't normally happen — onboarding provisions
      // one — but keep this call safe standalone/in tests).
      subscription = await this.billingService.createDefaultSubscription(tenantId, tx);
    }

    if (subscription.stripeCustomerId) {
      return subscription.stripeCustomerId;
    }

    // Keyed on the tenant so a retried request (a double-clicked Upgrade, a
    // client retry after a timeout) resolves to the same Customer instead of a
    // second one that would then hold its own subscription.
    const customer = await this.stripe.customers.create(
      { metadata: { tenantId } },
      { idempotencyKey: `customer:${tenantId}` },
    );

    await executor
      .update(subscriptions)
      .set({ stripeCustomerId: customer.id, updatedAt: new Date() })
      .where(eq(subscriptions.tenantId, tenantId));

    this.logger.log(`Created Stripe customer ${customer.id} for tenant ${tenantId}`);
    return customer.id;
  }

  /** A hosted Checkout session URL for subscribing `tenantId` to `priceId`. */
  async createCheckoutSession(args: { tenantId: string; customerId: string; priceId: string }): Promise<string> {
    const clientUrl = this.config.getOrThrow<string>('CLIENT_URL');

    const session = await this.stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: args.customerId,
      line_items: [{ price: args.priceId, quantity: 1 }],
      client_reference_id: args.tenantId,
      metadata: { tenantId: args.tenantId },
      subscription_data: { metadata: { tenantId: args.tenantId } },
      allow_promotion_codes: true,
      success_url: `${clientUrl}/settings/billing?checkout=success`,
      cancel_url: `${clientUrl}/settings/billing?checkout=cancel`,
    });

    if (!session.url) {
      throw new Error('Stripe did not return a Checkout Session URL');
    }
    return session.url;
  }

  /**
   * The customer's default card for display (brand/last4/expiry) — read live
   * from Stripe, never stored. Prefers the invoice-settings default payment
   * method, falling back to the most recent card on file. Returns null when the
   * customer has no card yet.
   */
  async getDefaultCard(
    customerId: string,
  ): Promise<{ brand: string; last4: string; expMonth: number; expYear: number } | null> {
    const customer = await this.stripe.customers.retrieve(customerId, {
      expand: ['invoice_settings.default_payment_method'],
    });
    if (customer.deleted) return null;

    const preferred = customer.invoice_settings?.default_payment_method;
    let pm: Stripe.PaymentMethod | null = preferred && typeof preferred !== 'string' ? preferred : null;

    if (!pm) {
      const cards = await this.stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 1 });
      pm = cards.data[0] ?? null;
    }

    if (!pm?.card) return null;
    return { brand: pm.card.brand, last4: pm.card.last4, expMonth: pm.card.exp_month, expYear: pm.card.exp_year };
  }

  /** A hosted Billing Portal session URL for managing the subscription/payment method. */
  async createPortalSession(args: { customerId: string }): Promise<string> {
    const clientUrl = this.config.getOrThrow<string>('CLIENT_URL');

    const session = await this.stripe.billingPortal.sessions.create({
      customer: args.customerId,
      return_url: `${clientUrl}/settings/billing`,
    });

    return session.url;
  }

  /**
   * The customer's one live subscription, or `null` (EPIC-07, STORY-040).
   *
   * Read from **Stripe**, never from `subscriptions`. Our row cannot answer this:
   * `subscriptions.tenant_id` is UNIQUE, so when a second subscription was created
   * the webhook simply overwrote `stripe_subscription_id` with the newer id and the
   * first one carried on billing with no local trace. Stripe is the only place the
   * duplicates are visible, which is also why {@link https://stripe.com/docs/api/subscriptions/list}
   * is queried with `status: 'all'` and filtered here rather than server-side.
   *
   * A customer found holding more than one live subscription is logged at error
   * level — that is an active double-charge and needs STORY-047 reconciliation, not
   * a silent pick. The newest is returned so the caller acts on what the customer
   * most recently bought.
   */
  async getLiveSubscription(customerId: string): Promise<Stripe.Subscription | null> {
    const { data } = await this.stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
    const live = data.filter((sub) => LIVE_SUBSCRIPTION_STATUSES.has(sub.status));

    if (live.length > 1) {
      this.logger.error(
        `Stripe customer ${customerId} holds ${live.length} live subscriptions ` +
          `(${live.map((s) => s.id).join(', ')}) — the customer is being billed more than once`,
      );
    }

    return [...live].sort((a, b) => b.created - a.created)[0] ?? null;
  }

  /**
   * Moves an existing subscription onto a different price (EPIC-07, STORY-041).
   *
   * Replaces the single item's price rather than adding one, so the customer ends
   * with exactly one subscription at the new rate.
   *
   * `invoiceImmediately` decides the proration behaviour, and the question it
   * answers is "does the customer owe money now?" — not "is this an upgrade?":
   * - **true** — `always_invoice` settles the prorated difference on the spot, and
   *   `error_if_incomplete` means a declined card leaves the customer on the plan
   *   they were already paying for rather than on a better one they have not paid
   *   for. Used for upgrades and for any change of billing interval, since moving
   *   monthly → yearly resets the cycle and the year has to be paid for.
   * - **false** — `create_prorations` puts the unused-time credit on the next
   *   invoice. Used for a same-interval downgrade, where invoicing now would emit a
   *   zero-or-negative invoice for no benefit.
   *
   * The idempotency key encodes **both** ends of the transition, not just the
   * target: a customer who goes Pro → Business → Pro inside the 24-hour key window
   * issues two genuinely different requests, and keying on the target alone would
   * replay the first response and silently leave them on Business.
   */
  async changeSubscriptionPlan(args: {
    subscription: Stripe.Subscription;
    priceId: string;
    invoiceImmediately: boolean;
  }): Promise<Stripe.Subscription> {
    const item = args.subscription.items.data[0];
    if (!item) {
      throw new Error(`Stripe subscription ${args.subscription.id} has no items to re-price`);
    }

    return this.stripe.subscriptions.update(
      args.subscription.id,
      {
        items: [{ id: item.id, price: args.priceId }],
        proration_behavior: args.invoiceImmediately ? 'always_invoice' : 'create_prorations',
        ...(args.invoiceImmediately ? { payment_behavior: 'error_if_incomplete' as const } : {}),
      },
      { idempotencyKey: `change-plan:${args.subscription.id}:${item.price.id}:${args.priceId}` },
    );
  }

  /**
   * Schedules the subscription to end at the period boundary, or clears that
   * schedule (EPIC-07, STORY-042).
   *
   * No idempotency key: setting a boolean is already idempotent, and a key would
   * actively break the cancel → resume → cancel sequence — Stripe replays the
   * stored *response* without re-applying the change, so the third call would
   * report success while leaving the subscription set to renew.
   */
  async setCancelAtPeriodEnd(subscriptionId: string, cancelAtPeriodEnd: boolean): Promise<Stripe.Subscription> {
    return this.stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: cancelAtPeriodEnd });
  }

  /** Verifies + decodes a raw webhook payload. Throws Stripe.errors.StripeSignatureVerificationError on a bad signature. */
  constructEvent(rawBody: Buffer, signature: string): Stripe.Event {
    const webhookSecret = this.config.get<string>('STRIPE_WEBHOOK_SECRET');
    if (!webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
    }
    return this.stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  }
}
