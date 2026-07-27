/**
 * GuestEntitlementPort (EPIC-02, STORY-016) — the seam EPIC-03 fills.
 *
 * Guest limits (guestsEnabled, maxGuestsPerProject) are a plan concern owned by
 * EPIC-03's EntitlementsService, which does not exist yet. Rather than couple
 * the invite flow to an unbuilt module, guest invites depend on this abstract
 * port. The default binding ({@link AllowAllGuestEntitlement}) permits
 * everything; EPIC-03 swaps only the provider, no invite-flow change needed.
 */
export abstract class GuestEntitlementPort {
  /**
   * Throw (402/403) if the plan forbids adding another guest to this project.
   * The no-op default never throws.
   */
  abstract assertCanInviteGuest(tenantId: string, projectId: string): Promise<void>;
}
