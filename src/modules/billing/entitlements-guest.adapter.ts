import { Injectable } from '@nestjs/common';

import { GuestEntitlementPort } from '../guest/guest-entitlement.port';
import { EntitlementsService } from './entitlements.service';

/**
 * Backs the EPIC-02 GuestEntitlementPort seam with real plan enforcement
 * (EPIC-03, STORY-019). Replaces AllowAllGuestEntitlement: guest invites now
 * require `guestsEnabled` and respect `maxGuestsPerProject`. The invite flow is
 * unchanged — only the provider binding moves here.
 */
@Injectable()
export class EntitlementsGuestAdapter extends GuestEntitlementPort {
  constructor(private readonly entitlements: EntitlementsService) {
    super();
  }

  async assertCanInviteGuest(tenantId: string, projectId: string): Promise<void> {
    await this.entitlements.assertCanInviteGuest(tenantId, projectId);
  }
}
