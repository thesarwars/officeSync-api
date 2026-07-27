import { Global, Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { EntitlementsService } from './entitlements.service';
import { EntitlementsGuestAdapter } from './entitlements-guest.adapter';
import { GuestEntitlementPort } from '../guest/guest-entitlement.port';
import { DatabaseModule } from '../../core/db';

/**
 * Billing Module
 *
 * Owns subscriptions/plans and the EntitlementsService (EPIC-03), the single
 * authority for per-workspace limits. Global so every limit-bound create path
 * (project/task/user/guest/storage) and feature gate can inject it without
 * importing this module. Also rebinds the EPIC-02 GuestEntitlementPort to the
 * real entitlements-backed adapter (overriding the allow-all default).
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
  ],
  exports: [BillingService, EntitlementsService, GuestEntitlementPort],
})
export class BillingModule {}
