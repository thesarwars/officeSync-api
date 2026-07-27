import { Injectable } from '@nestjs/common';

import { GuestEntitlementPort } from './guest-entitlement.port';

/**
 * The default GuestEntitlementPort binding for EPIC-02: guests are unlimited.
 * EPIC-03 replaces this provider with one backed by the plan's entitlements.
 */
@Injectable()
export class AllowAllGuestEntitlement extends GuestEntitlementPort {
  async assertCanInviteGuest(): Promise<void> {
    // No plan limits enforced yet.
  }
}
