import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { EntitlementsService } from './entitlements.service';
import { EntitlementsGuestAdapter } from './entitlements-guest.adapter';
import { GuestEntitlementPort } from '../guest/guest-entitlement.port';
import { DatabaseModule } from '../../core/db';
import { STRIPE_CLIENT, STRIPE_API_VERSION, STRIPE_PLACEHOLDER_SECRET_KEY } from './stripe.constants';
import { StripeService } from './stripe.service';
import { StripeReadinessService } from './stripe-readiness.service';
import { WebhookService } from './webhook.service';

/**
 * Billing Module
 *
 * Owns subscriptions/plans and the EntitlementsService (EPIC-03), the single
 * authority for per-workspace limits. Global so every limit-bound create path
 * (project/task/user/guest/storage) and feature gate can inject it without
 * importing this module. Also rebinds the EPIC-02 GuestEntitlementPort to the
 * real entitlements-backed adapter (overriding the allow-all default), and
 * (EPIC-04) owns the Stripe client + checkout/portal/webhook flows, extended in
 * EPIC-07 with the subscription lifecycle (change plan, cancel, resume) and a
 * boot-time readiness check over the per-environment Stripe price wiring.
 */
@Global()
@Module({
  imports: [DatabaseModule],
  controllers: [BillingController],
  providers: [
    BillingService,
    EntitlementsService,
    EntitlementsGuestAdapter,
    { provide: GuestEntitlementPort, useClass: EntitlementsGuestAdapter },
    {
      // Constructing the SDK client makes no network call, so a missing key
      // (local dev / CI without Stripe configured) never blocks boot — it
      // just means any call that actually reaches Stripe fails at call time.
      // `|| ` (not `??`) on purpose: .env ships STRIPE_SECRET_KEY as an empty
      // string, which is "set" as far as z.string().optional() is concerned.
      // The placeholder is a named constant because callers that must degrade
      // instead of failing (EPIC-06's card read) test for it — see
      // `isStripeConfigured`.
      provide: STRIPE_CLIENT,
      useFactory: (config: ConfigService) =>
        new Stripe(config.get<string>('STRIPE_SECRET_KEY') || STRIPE_PLACEHOLDER_SECRET_KEY, {
          apiVersion: STRIPE_API_VERSION,
        }),
      inject: [ConfigService],
    },
    StripeService,
    StripeReadinessService,
    WebhookService,
  ],
  exports: [BillingService, EntitlementsService, GuestEntitlementPort, STRIPE_CLIENT, StripeService, WebhookService],
})
export class BillingModule {}
