-- Remove the trial plan (2026-08-13).
--
-- The product used to give every new workspace 30 days on a hidden `trial` plan carrying
-- Pro-equivalent limits: `BillingService.createTrialSubscription` created that plan row on
-- demand, subscribed the tenant to it with `status = 'trial'`, and `markAsOnboarded` put the
-- tenant on `status = 'trial'` too. That plan is gone. A new workspace now starts on the
-- real, public **Free** plan with `status = 'active'` and no countdown.
--
-- This migration moves the databases that already ran the old path onto that footing. It is
-- data + one column default; the enum values `subscription_status.trial` and
-- `tenant_status.trial` are deliberately NOT dropped. Removing an enum value requires
-- rewriting the type and every column that uses it, and both values still have legitimate
-- readers: historical rows, and a trial configured on the Stripe side, which arrives as
-- `trialing` and is mapped to `trial` by WebhookService.mapSubscriptionStatus.
--
-- Idempotent throughout: every statement is a no-op on a database that has already run it
-- (the trial plan no longer exists, no row is left in a `trial` status, and SET DEFAULT is
-- naturally idempotent).

-- 1. Repoint every subscription sitting on the trial plan onto Free, and end the trial.
--
-- Joined to the `free` row rather than a subquery so that a database somehow missing it
-- updates nothing at all — better than half-migrating onto a NULL plan_id, which the NOT
-- NULL constraint would reject mid-deploy anyway. `plans.code` is unique, so this can match
-- at most one row.
UPDATE subscriptions s
SET plan_id    = f.id,
    status     = 'active',
    trial_end  = NULL,
    updated_at = now()
FROM plans f, plans t
WHERE f.code = 'free'
  AND t.code = 'trial'
  AND s.plan_id = t.id;
--> statement-breakpoint

-- 2. Any remaining `trial` subscription is one Stripe reported as `trialing` against a real
-- paid plan. Its plan is deliberately left alone — repointing it to Free would downgrade a
-- paying customer — but the status is normalized so nothing in the product still branches on
-- a trial that no longer exists. If such a subscription is genuinely still trialing in
-- Stripe, the next `customer.subscription.updated` webhook rewrites the status from the
-- source of truth.
UPDATE subscriptions
SET status     = 'active',
    trial_end  = NULL,
    updated_at = now()
WHERE status = 'trial';
--> statement-breakpoint

-- 3. Tenants tracked the trial separately from subscriptions, so they move too.
--
-- The trial dates are cleared for **every** tenant, not only the ones whose status changes:
-- `TenantService.create` stamped `trial_started_at`/`trial_ends_at` on every tenant ever
-- created, and those columns are still exposed on the tenant API. Leaving them populated
-- would keep advertising an end date for a trial that cannot exist. The columns themselves
-- are kept (dropping them is a separate, riskier change) — they are simply never written now.
UPDATE tenants
SET status           = CASE WHEN status = 'trial' THEN 'active'::tenant_status ELSE status END,
    trial_started_at = NULL,
    trial_ends_at    = NULL,
    updated_at       = now()
WHERE status = 'trial'
   OR trial_started_at IS NOT NULL
   OR trial_ends_at IS NOT NULL;
--> statement-breakpoint

-- 4. Drop the trial plan itself.
--
-- Guarded by NOT EXISTS rather than run bare. `subscriptions.plan_id` references `plans.id`
-- with no ON DELETE action, so a subscription this migration failed to move would turn the
-- DELETE into a foreign-key violation and abort the deploy. Statement 1 is what moves them;
-- if it somehow could not (no `free` row), skipping the delete leaves an unreferenced-by-
-- nothing legacy plan behind, which is recoverable — a failed migration halfway through a
-- release is not. The same trade-off migration 0028 makes.
DELETE FROM plans p
WHERE p.code = 'trial'
  AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.plan_id = p.id);

-- One more change belongs to this one and is deliberately not here: the
-- `subscriptions.status` column default, which followed the old behaviour and made an
-- insert that named no status a trial. That is a schema change, so it lives in the
-- drizzle-generated `0031_subscription_status_default.sql` and in the snapshot that goes
-- with it. Writing the ALTER by hand in this file instead left the 0030 snapshot claiming
-- a default the migration had actually changed — `drizzle-kit generate` then re-emitted it
-- as pending drift, which is how it was caught.
