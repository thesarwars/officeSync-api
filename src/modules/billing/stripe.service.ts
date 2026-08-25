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

    const customer = await this.stripe.customers.create({ metadata: { tenantId } });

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

  /** Verifies + decodes a raw webhook payload. Throws Stripe.errors.StripeSignatureVerificationError on a bad signature. */
  constructEvent(rawBody: Buffer, signature: string): Stripe.Event {
    const webhookSecret = this.config.get<string>('STRIPE_WEBHOOK_SECRET');
    if (!webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
    }
    return this.stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  }
}
