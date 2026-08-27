import { Injectable, Inject } from '@nestjs/common';
import { eq, or } from 'drizzle-orm';
import { Logger } from 'nestjs-pino';
import Stripe from 'stripe';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbTransaction } from '../../core/db';
import {
  billingHistory,
  invoices,
  plans,
  subscriptions,
  subscriptionStatusEnum,
  invoiceStatusEnum,
  type InsertSubscription,
} from './schema/billing.schema';

type SubscriptionStatus = (typeof subscriptionStatusEnum.enumValues)[number];
type InvoiceStatus = (typeof invoiceStatusEnum.enumValues)[number];

/**
 * An invoice line, with the two places the pinned API version exposes its price.
 * `pricing.price_details.price` is the current shape and `price.id` the legacy one;
 * both are present on a live invoice today, and reading either keeps this working
 * across the version bump that eventually drops one.
 */
type InvoiceLineWithPrice = Stripe.InvoiceLineItem & {
  pricing?: { price_details?: { price?: string | null } | null } | null;
  price?: { id?: string | null } | null;
};

/**
 * WebhookService (EPIC-04, STORY-024)
 *
 * Applies verified Stripe webhook events to the billing tables. Every event is
 * processed in a single DB transaction: an idempotency row is inserted into
 * `billing_history` keyed on `stripe_event_id` first (via `onConflictDoNothing`),
 * and a replayed event — Stripe retries on anything but a 2xx, and can also
 * just send the same event twice — is a no-op the moment that insert reports
 * no row. Only once that guard passes do we touch `subscriptions`/`invoices`.
 */
@Injectable()
export class WebhookService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  async handleEvent(event: Stripe.Event): Promise<void> {
    await this.db.transaction(async (tx) => {
      const tenantId = await this.resolveTenantId(tx, event);
      if (!tenantId) {
        this.logger.warn(`Stripe webhook ${event.type} (${event.id}): could not resolve a tenant, skipping`);
        return;
      }

      const [inserted] = await tx
        .insert(billingHistory)
        .values({
          tenantId,
          eventType: event.type,
          stripeEventId: event.id,
          // `payload` is a `text` column typed `Record<string, any>` for readers (see
          // notification.schema.ts's `payload` for the same pattern) — pg serialises a
          // plain-object insert value via JSON.stringify itself, but we do it explicitly
          // here since we already have the string form for the double-cast below.
          payload: JSON.stringify(event) as unknown as Record<string, unknown>,
        })
        .onConflictDoNothing({ target: billingHistory.stripeEventId })
        .returning();

      if (!inserted) {
        this.logger.log(`Stripe webhook ${event.type} (${event.id}): already processed, skipping`);
        return;
      }

      switch (event.type) {
        case 'checkout.session.completed':
          await this.onCheckoutCompleted(tx, tenantId, event.data.object);
          break;
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
          await this.onSubscriptionEvent(tx, tenantId, event.data.object);
          break;
        case 'invoice.created':
        case 'invoice.finalized':
        case 'invoice.paid':
        case 'invoice.payment_failed':
          await this.onInvoiceEvent(tx, tenantId, event.data.object);
          break;
        case 'payment_method.attached':
        case 'payment_method.detached':
        case 'payment_method.updated':
          // No payment_methods table (EPIC-04 doesn't need one) — the
          // billing_history row inserted above is the record of the event.
          break;
        default:
          this.logger.debug(`Stripe webhook ${event.type} (${event.id}): no handler, recorded to billing_history only`);
      }
    });
  }

  /**
   * Resolves the tenant an event belongs to, trying (in order): metadata on
   * the event's object, a Checkout Session's `client_reference_id`, the
   * subscription metadata snapshot Stripe carries onto invoices, and finally a
   * lookup of the object's Stripe customer/subscription id against an
   * existing `subscriptions` row.
   */
  private async resolveTenantId(tx: DbTransaction, event: Stripe.Event): Promise<string | null> {
    const obj = event.data.object as unknown as {
      metadata?: Record<string, string> | null;
      client_reference_id?: string | null;
      customer?: string | { id: string } | null;
      subscription?: string | { id: string } | null;
      object?: string;
      id?: string;
      parent?: {
        subscription_details?: {
          subscription?: string | { id: string };
          metadata?: Record<string, string> | null;
        } | null;
      } | null;
    };

    const directTenantId = obj.metadata?.tenantId;
    if (directTenantId) return directTenantId;

    if (obj.client_reference_id) return obj.client_reference_id;

    const subMetaTenantId = obj.parent?.subscription_details?.metadata?.tenantId;
    if (subMetaTenantId) return subMetaTenantId;

    const customerId = this.extractId(obj.customer);
    if (customerId) {
      const row = await tx.query.subscriptions.findFirst({ where: eq(subscriptions.stripeCustomerId, customerId) });
      if (row) return row.tenantId;
    }

    const subscriptionId =
      obj.object === 'subscription'
        ? obj.id
        : (this.extractId(obj.subscription) ?? this.extractId(obj.parent?.subscription_details?.subscription));
    if (subscriptionId) {
      const row = await tx.query.subscriptions.findFirst({
        where: eq(subscriptions.stripeSubscriptionId, subscriptionId),
      });
      if (row) return row.tenantId;
    }

    return null;
  }

  private extractId(value: string | { id: string } | null | undefined): string | undefined {
    if (!value) return undefined;
    return typeof value === 'string' ? value : value.id;
  }

  /**
   * A completed Checkout Session confirms the Customer/Subscription pairing.
   * The authoritative plan/status/period mapping is left to the
   * `customer.subscription.*` events Stripe sends alongside it, which carry
   * the subscribed price directly — this only needs to flip the tenant active
   * and record the Stripe ids.
   */
  private async onCheckoutCompleted(
    tx: DbTransaction,
    tenantId: string,
    session: Stripe.Checkout.Session,
  ): Promise<void> {
    const customerId = this.extractId(session.customer);
    const subscriptionId = this.extractId(session.subscription);

    await this.upsertSubscription(tx, tenantId, {
      ...(customerId ? { stripeCustomerId: customerId } : {}),
      ...(subscriptionId ? { stripeSubscriptionId: subscriptionId } : {}),
      status: 'active',
    });
  }

  private async onSubscriptionEvent(tx: DbTransaction, tenantId: string, sub: Stripe.Subscription): Promise<void> {
    const item = sub.items.data[0];
    const planId = item?.price?.id ? await this.resolvePlanId(tx, item.price.id) : undefined;

    await this.upsertSubscription(tx, tenantId, {
      ...(planId ? { planId } : {}),
      stripeCustomerId: this.extractId(sub.customer),
      stripeSubscriptionId: sub.id,
      status: this.mapSubscriptionStatus(sub.status),
      cancelAtPeriodEnd: sub.cancel_at_period_end,
      ...(item?.current_period_start ? { currentPeriodStart: new Date(item.current_period_start * 1000) } : {}),
      ...(item?.current_period_end ? { currentPeriodEnd: new Date(item.current_period_end * 1000) } : {}),
    });
  }

  private async onInvoiceEvent(tx: DbTransaction, tenantId: string, invoice: Stripe.Invoice): Promise<void> {
    if (!invoice.id) return; // preview invoice — nothing persisted to key off of

    const status = this.mapInvoiceStatus(invoice.status);
    const paidAt = invoice.status_transitions?.paid_at ? new Date(invoice.status_transitions.paid_at * 1000) : null;

    const fields = {
      amountDue: invoice.amount_due,
      amountPaid: invoice.amount_paid,
      currency: invoice.currency.toUpperCase(),
      status,
      billingReason: invoice.billing_reason ?? null,
      invoicePdfUrl: invoice.invoice_pdf ?? null,
      hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
      paidAt,
      // Snapshotted now rather than joined later — see migration 0032.
      planName: await this.resolveInvoicePlanName(tx, invoice),
      invoiceNumber: invoice.number ?? null,
    };

    await tx
      .insert(invoices)
      .values({ tenantId, stripeInvoiceId: invoice.id, ...fields })
      .onConflictDoUpdate({
        target: invoices.stripeInvoiceId,
        set: { ...fields, updatedAt: new Date() },
      });
  }

  /**
   * Applies a partial patch to the tenant's subscription row, creating it (on
   * a safe fallback plan) if one somehow doesn't exist yet — every tenant gets
   * one at onboarding, but a webhook must never crash on a missing row.
   */
  private async upsertSubscription(
    tx: DbTransaction,
    tenantId: string,
    patch: Partial<InsertSubscription>,
  ): Promise<void> {
    const existing = await tx.query.subscriptions.findFirst({ where: eq(subscriptions.tenantId, tenantId) });

    if (existing) {
      await tx
        .update(subscriptions)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(subscriptions.tenantId, tenantId));
      return;
    }

    const planId = patch.planId ?? (await this.fallbackPlanId(tx));
    // `active`, not `trial`. This default only applies when the patch carries no
    // status of its own, and the plan it lands on is `fallbackPlanId`'s Free row —
    // creating that as a trial would resurrect the state migration 0030 cleared.
    // A Stripe-side trial still arrives as an explicit `status` in the patch (see
    // mapSubscriptionStatus) and overrides this.
    await tx.insert(subscriptions).values({ status: 'active', ...patch, tenantId, planId });
  }

  private async fallbackPlanId(tx: DbTransaction): Promise<string> {
    const free = await tx.query.plans.findFirst({ where: eq(plans.code, 'free') });
    if (free) return free.id;

    const [any] = await tx.select({ id: plans.id }).from(plans).limit(1);
    if (any) return any.id;

    throw new Error('Cannot create a subscription from a webhook: no plan rows exist');
  }

  /**
   * The plan an invoice is for, by name, or `null` when no line maps to one we know.
   *
   * A plan change produces **two** lines — a credit for the unused time on the old
   * plan and a charge for the new one — so the last positively-priced line is the
   * plan the customer actually moved onto. Taking the first line would label that
   * invoice with the plan they just left.
   */
  private async resolveInvoicePlanName(tx: DbTransaction, invoice: Stripe.Invoice): Promise<string | null> {
    const lines = (invoice.lines?.data ?? []) as InvoiceLineWithPrice[];
    const charged = lines.filter((line) => (line.amount ?? 0) > 0);
    const line = charged[charged.length - 1] ?? lines[lines.length - 1];

    const priceId = line?.pricing?.price_details?.price ?? line?.price?.id;
    if (!priceId) return null;

    const plan = await tx.query.plans.findFirst({
      where: or(eq(plans.stripePriceIdMonthly, priceId), eq(plans.stripePriceIdYearly, priceId)),
    });
    return plan?.name ?? null;
  }

  private async resolvePlanId(tx: DbTransaction, priceId: string): Promise<string | undefined> {
    const plan = await tx.query.plans.findFirst({
      where: or(eq(plans.stripePriceIdMonthly, priceId), eq(plans.stripePriceIdYearly, priceId)),
    });
    return plan?.id;
  }

  private mapSubscriptionStatus(status: Stripe.Subscription.Status): SubscriptionStatus {
    switch (status) {
      // Stripe's own trial, not ours. Removing the `trial` plan ended the 30-day
      // onboarding trial the product used to run itself; a trial configured on a
      // Stripe price is a different thing and still has to map somewhere truthful.
      case 'trialing':
        return 'trial';
      case 'active':
        return 'active';
      case 'past_due':
        return 'past_due';
      case 'paused':
        return 'suspended';
      case 'canceled':
      case 'incomplete_expired':
      case 'unpaid':
        return 'canceled';
      case 'incomplete':
      default:
        return 'past_due';
    }
  }

  private mapInvoiceStatus(status: Stripe.Invoice.Status | null): InvoiceStatus {
    return status ?? 'draft';
  }
}
