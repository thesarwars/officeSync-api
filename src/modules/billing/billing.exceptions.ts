import { ConflictException } from '@nestjs/common';

/**
 * Thrown when a billing action is refused because the workspace's subscription
 * is not in a state that allows it (EPIC-07).
 *
 * 409, not 400: the request itself is well-formed and would have been valid a
 * moment earlier or later — what makes it wrong is the current subscription
 * state. Carries a machine-readable `code` so the client can route the user to
 * the action that *is* available (checkout vs change-plan vs resume) instead of
 * showing a dead-end error, mirroring {@link EntitlementException}'s contract.
 */
export class BillingStateException extends ConflictException {
  constructor(code: string, message: string) {
    super({ code, message, error: 'Conflict' });
  }
}

/** Machine codes surfaced to the client for subscription-state refusals. */
export const BILLING_CODES = {
  /** Checkout attempted while a live Stripe subscription already exists — use change-plan. */
  subscriptionExists: 'SUBSCRIPTION_EXISTS',
  /** Change-plan/cancel/resume attempted with no live Stripe subscription — use checkout. */
  noSubscription: 'NO_ACTIVE_SUBSCRIPTION',
  /** Change-plan to the price the subscription is already on. */
  alreadyOnPlan: 'ALREADY_ON_PLAN',
  /** Resume attempted on a subscription that is not scheduled to cancel. */
  notScheduledToCancel: 'NOT_SCHEDULED_TO_CANCEL',
} as const;
