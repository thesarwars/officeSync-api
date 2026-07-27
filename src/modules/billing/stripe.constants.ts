/**
 * Stripe client wiring (EPIC-04).
 *
 * The Stripe SDK's `apiVersion` must be pinned to a literal it recognises.
 * `Stripe.API_VERSION` is the SDK's own "latest known" constant (both at
 * runtime and in its types), so pinning to it tracks a `stripe` package
 * upgrade automatically instead of drifting out of sync with a hand-typed
 * string.
 */
import Stripe from 'stripe';

/** DI token for the Stripe SDK client, provided in BillingModule. */
export const STRIPE_CLIENT = Symbol('STRIPE_CLIENT');

/** Pinned Stripe API version, matching the installed SDK's latest. */
export const STRIPE_API_VERSION = Stripe.API_VERSION;
