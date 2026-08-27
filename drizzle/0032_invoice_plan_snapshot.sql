-- EPIC-07 — name the plan an invoice was for, and keep Stripe's invoice number.
--
-- The billing history listed each invoice by our internal `invoices.id` UUID, which
-- means nothing to the person reading it. Both columns are snapshots taken when the
-- invoice event arrives, not lookups:
--
--   `plan_name`      — an invoice is a record of what was charged at the time. Joining
--                      to `plans` would relabel a six-month-old invoice whenever a tier
--                      is renamed, which misstates history. Same reasoning as
--                      `project_emails.subject_snapshot`.
--   `invoice_number` — Stripe's human-facing number (e.g. 5BFNK1MW-0002). It is what
--                      appears on the PDF and what a customer quotes to support, and it
--                      is the fallback when the plan cannot be resolved.
--
-- Both nullable and additive: rows written before this migration keep NULL, and the UI
-- falls back rather than inventing a value for them.
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "plan_name" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "invoice_number" text;
