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

/**
 * The key `BillingModule` constructs `STRIPE_CLIENT` with when `STRIPE_SECRET_KEY` is unset
 * or empty. Constructing the SDK makes no network call, so an unconfigured environment ends
 * up holding a live-looking client that only fails once a call actually reaches Stripe.
 * Named here so the two places that care — the factory that installs it and the read paths
 * that must not attempt a doomed round trip — agree on the same literal.
 */
export const STRIPE_PLACEHOLDER_SECRET_KEY = 'sk_test_dummy';

/**
 * Whether Stripe is really configured. Unset, empty, and the {@link STRIPE_PLACEHOLDER_SECRET_KEY}
 * placeholder all count as "not configured" — a caller that must degrade rather than fail
 * (EPIC-06's card lookup) checks this instead of discovering it from an authentication error
 * one network timeout later.
 */
export function isStripeConfigured(secretKey: string | undefined): boolean {
  return Boolean(secretKey) && secretKey !== STRIPE_PLACEHOLDER_SECRET_KEY;
}

/**
 * Whether the configured key addresses Stripe's **test** mode. Only `sk_live_`/`rk_live_`
 * keys are live, so anything else — including no key at all — is treated as test. That is the
 * safe default for a dashboard deep link: a test-mode URL against live data lands on a Stripe
 * "not found" page, whereas the reverse would send an operator to a live customer record from
 * a test environment.
 */
function isStripeTestMode(secretKey: string | undefined): boolean {
  return !secretKey?.includes('_live_');
}

/**
 * Deep link to a customer in the Stripe dashboard (EPIC-06, STORY-030):
 * `https://dashboard.stripe.com/{test/}customers/{id}`. `null` when the organization has no
 * Stripe customer. Lives in this file — next to the key that decides the `test/` segment —
 * so the URL shape is defined once for every back-office surface that links out to Stripe.
 */
export function stripeDashboardCustomerUrl(
  customerId: string | null | undefined,
  secretKey: string | undefined,
): string | null {
  if (!customerId) return null;
  return `https://dashboard.stripe.com/${isStripeTestMode(secretKey) ? 'test/' : ''}customers/${customerId}`;
}
