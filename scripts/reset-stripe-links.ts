import { ConfigService } from '@nestjs/config';
import { isNotNull, or, sql } from 'drizzle-orm';
import 'dotenv/config';

import { createDrizzleClient } from '../src/config/database.config';
import type { Database } from '../src/core/db';
import { plans, subscriptions } from '../src/modules/billing/schema/billing.schema';

/**
 * EPIC-07 / STORY-039 — cut this database's links to a Stripe account.
 *
 * Stripe object ids are scoped to one account **and one mode**. A live-mode
 * `cus_…` does not exist in test mode, so pointing an environment at a sandbox key
 * without clearing the ids leaves every billing call failing with
 * `No such customer` — and the ids give no hint of which mode they belong to,
 * because they are not marked. Switching an environment between live and sandbox
 * therefore means: run this, re-run `pnpm db:setup:stripe` under the new key, and
 * re-point the webhook endpoint and its signing secret.
 *
 * What it clears:
 * - `plans.stripe_product_id`, `stripe_price_id_monthly`, `stripe_price_id_yearly`
 * - `subscriptions.stripe_customer_id`, `stripe_subscription_id`
 *
 * What it does **not** touch: plan pricing, limits, subscription status, invoices,
 * or `billing_history`. Nothing about a customer's entitlements changes — only the
 * pointers into Stripe.
 *
 * **This does not cancel anything in Stripe.** Subscriptions in the old account keep
 * billing; forgetting the ids is not the same as ending the relationship. Against a
 * live production database that is a way to lose track of paying customers, which is
 * why it refuses to run without `--confirm`.
 *
 *   pnpm db:stripe:reset --confirm
 */
async function resetStripeLinks(db: Database): Promise<void> {
  const linkedPlans = await db
    .update(plans)
    .set({ stripeProductId: null, stripePriceIdMonthly: null, stripePriceIdYearly: null, updatedAt: new Date() })
    .where(or(isNotNull(plans.stripeProductId), isNotNull(plans.stripePriceIdMonthly), isNotNull(plans.stripePriceIdYearly)))
    .returning({ code: plans.code });

  const linkedSubs = await db
    .update(subscriptions)
    .set({ stripeCustomerId: null, stripeSubscriptionId: null, updatedAt: new Date() })
    .where(or(isNotNull(subscriptions.stripeCustomerId), isNotNull(subscriptions.stripeSubscriptionId)))
    .returning({ tenantId: subscriptions.tenantId });

  console.log(`Cleared Stripe ids from ${linkedPlans.length} plan(s): ${linkedPlans.map((p) => p.code).join(', ') || '—'}`);
  console.log(`Cleared Stripe ids from ${linkedSubs.length} subscription row(s)`);
}

async function main(): Promise<void> {
  if (!process.argv.includes('--confirm')) {
    console.error(
      'Refusing to run without --confirm.\n\n' +
        'This forgets which Stripe customers and subscriptions belong to this database.\n' +
        'It does NOT cancel them — anything live in the old account keeps billing.\n' +
        'Only run this when deliberately moving an environment to a different Stripe\n' +
        'account or mode, and never against production without checking first.\n\n' +
        '  pnpm db:stripe:reset --confirm',
    );
    process.exit(1);
  }

  const config = new ConfigService();
  const db = createDrizzleClient(config);

  try {
    const result = await db.execute<{ database: string }>(sql`select current_database() as database`);
    // Name the database out loud before touching it — this script is only ever
    // dangerous when run against one the operator did not mean to point at.
    console.log(`Resetting Stripe links in database "${result.rows[0]?.database ?? 'unknown'}"...`);
    await resetStripeLinks(db);
    console.log('Done. Now run `pnpm db:setup:stripe` with the new key, and re-point the webhook endpoint + secret.');
    process.exit(0);
  } catch (error) {
    console.error('Stripe link reset failed:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
