-- STORY-018 plan seed, promoted from `scripts/seed-plans.ts` into the migration chain
-- (2026-08-12).
--
-- `plans` has been created empty since migration 0000, and the four pricing tiers only
-- ever existed in an npm script nobody is obliged to run. A database that applied the
-- migration chain therefore has an empty plan catalog: nothing to show on the pricing
-- page, and no `free` row for the entitlements service to resolve against (it falls back
-- to the FREE_LIMITS constant, so enforcement still works — but the catalog is bare).
--
-- Values are kept identical to `PLAN_SEEDS` in `scripts/seed-plans.ts`; the script stays
-- as the way to re-seed after editing prices. Yearly price = 15% off twelve months at the
-- monthly rate, so the two never drift:
--   pro       1000/mo -> round(1000 * 12 * 0.85) = 10200/yr
--   business  2500/mo -> round(2500 * 12 * 0.85) = 25500/yr
-- Enterprise is negotiated, so it carries no list price.
--
-- `limits` is the entitlements source of truth and is DB-configurable — editing a row's
-- jsonb changes enforcement with no redeploy. `max_users` mirrors `limits.maxUsers` for
-- the legacy column.
--
-- Idempotent: upsert on the existing `plans_code_unique` constraint. Re-running refreshes
-- prices and limits and never duplicates. `deleted_at` is cleared so a tier soft-deleted
-- by hand comes back on re-seed, matching the script. The `stripe_product_id` and
-- `stripe_price_id_*` columns are deliberately left out of the update set: they are
-- populated per-environment by `scripts/setup-stripe-products.ts`, and re-seeding must
-- not unlink a live Stripe product.
--
-- Deliberately NOT touched: the `trial` plan. It is created on demand by
-- `BillingService.createTrialSubscription`, kept `active = false` so it stays out of the
-- public catalog, and seeding it here would put it in front of customers.

INSERT INTO plans (name, code, price_amount, price_amount_yearly, currency, interval, max_users, limits, active)
VALUES
  (
    'Free', 'free', 0, 0, 'USD', 'month', 3,
    '{"maxUsers":3,"maxProjects":1,"maxTasks":50,"maxGuestsTotal":0,"maxGuestsPerProject":0,"storageBytes":1073741824,"historyDays":90,"ganttEnabled":true,"advancedSearch":false,"followUpReminders":false,"emailSignature":false,"guestsEnabled":false}'::jsonb,
    true
  ),
  (
    'Pro', 'pro', 1000, 10200, 'USD', 'month', 10,
    '{"maxUsers":10,"maxProjects":10,"maxTasks":500,"maxGuestsTotal":10,"maxGuestsPerProject":1,"storageBytes":5368709120,"historyDays":null,"ganttEnabled":true,"advancedSearch":true,"followUpReminders":true,"emailSignature":true,"guestsEnabled":true}'::jsonb,
    true
  ),
  (
    'Business', 'business', 2500, 25500, 'USD', 'month', NULL,
    '{"maxUsers":null,"maxProjects":null,"maxTasks":null,"maxGuestsTotal":null,"maxGuestsPerProject":null,"storageBytes":5368709120,"historyDays":null,"ganttEnabled":true,"advancedSearch":true,"followUpReminders":true,"emailSignature":true,"guestsEnabled":true}'::jsonb,
    true
  ),
  (
    'Enterprise', 'enterprise', 0, NULL, 'USD', 'month', NULL,
    '{"maxUsers":null,"maxProjects":null,"maxTasks":null,"maxGuestsTotal":null,"maxGuestsPerProject":null,"storageBytes":null,"historyDays":null,"ganttEnabled":true,"advancedSearch":true,"followUpReminders":true,"emailSignature":true,"guestsEnabled":true}'::jsonb,
    true
  )
ON CONFLICT (code) DO UPDATE SET
  name                = EXCLUDED.name,
  price_amount        = EXCLUDED.price_amount,
  price_amount_yearly = EXCLUDED.price_amount_yearly,
  max_users           = EXCLUDED.max_users,
  limits              = EXCLUDED.limits,
  active              = true,
  deleted_at          = NULL,
  updated_at          = now();
