import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import 'dotenv/config';
import Stripe from 'stripe';

import { createDrizzleClient } from '../src/config/database.config';
import type { Database } from '../src/core/db';
import { plans, type Plan } from '../src/modules/billing/schema/billing.schema';
import { STRIPE_API_VERSION } from '../src/modules/billing/stripe.constants';

/**
 * EPIC-04 bootstrap: creates (or reuses) the Stripe Products/Prices backing
 * the self-serve plans, and writes their ids onto `plans.stripeProductId` /
 * `stripePriceIdMonthly` / `stripePriceIdYearly` so STORY-023 checkout can
 * look them up.
 *
 * Idempotent: a plan that already has a `stripeProductId` reuses it, and each
 * price is keyed by a stable `lookup_key` (`<planCode>_<interval>ly`) so
 * re-running never creates duplicate prices. Free/Enterprise are out of
 * scope — Free has no Stripe price, Enterprise is negotiated out-of-band via
 * `subscriptions.limits_override`. Pro and Business each get a monthly AND a
 * yearly price; any interval whose `priceAmount*` column is null on the plan
 * row is skipped (so this stays correct if a plan drops a yearly price).
 */
interface PriceSeed {
  planCode: string;
  interval: 'month' | 'year';
  lookupKey: string;
  amountField: 'priceAmount' | 'priceAmountYearly';
}

const PRICE_SEEDS: PriceSeed[] = [
  { planCode: 'pro', interval: 'month', lookupKey: 'pro_monthly', amountField: 'priceAmount' },
  { planCode: 'pro', interval: 'year', lookupKey: 'pro_yearly', amountField: 'priceAmountYearly' },
  { planCode: 'business', interval: 'month', lookupKey: 'business_monthly', amountField: 'priceAmount' },
  { planCode: 'business', interval: 'year', lookupKey: 'business_yearly', amountField: 'priceAmountYearly' },
];

async function getOrCreateProductId(stripe: Stripe, plan: Plan): Promise<string> {
  if (plan.stripeProductId) return plan.stripeProductId;

  const product = await stripe.products.create({
    name: `OfficeSync ${plan.name}`,
    metadata: { planCode: plan.code },
  });
  return product.id;
}

async function getOrCreatePriceId(
  stripe: Stripe,
  args: { productId: string; lookupKey: string; unitAmount: number; interval: 'month' | 'year'; currency: string },
): Promise<string> {
  const existing = await stripe.prices.list({ lookup_keys: [args.lookupKey], limit: 1 });
  if (existing.data[0]) return existing.data[0].id;

  const price = await stripe.prices.create({
    product: args.productId,
    currency: args.currency.toLowerCase(),
    unit_amount: args.unitAmount,
    recurring: { interval: args.interval },
    lookup_key: args.lookupKey,
  });
  return price.id;
}

export async function setupStripeProducts(db: Database, stripe: Stripe): Promise<void> {
  const planCodes = [...new Set(PRICE_SEEDS.map((seed) => seed.planCode))];

  for (const code of planCodes) {
    const [plan] = await db.select().from(plans).where(eq(plans.code, code)).limit(1);
    if (!plan) {
      console.warn(`Plan '${code}' not found — run \`pnpm db:seed:plans\` first. Skipping.`);
      continue;
    }

    const productId = await getOrCreateProductId(stripe, plan);
    if (productId !== plan.stripeProductId) {
      await db.update(plans).set({ stripeProductId: productId, updatedAt: new Date() }).where(eq(plans.id, plan.id));
      console.log(`Plan '${code}': product ${productId}`);
    } else {
      console.log(`Plan '${code}': reusing product ${productId}`);
    }

    for (const seed of PRICE_SEEDS.filter((s) => s.planCode === code)) {
      const amount = plan[seed.amountField];
      if (amount === null || amount === undefined) {
        console.log(`Plan '${code}': no ${seed.amountField} set, skipping ${seed.interval}ly price`);
        continue;
      }

      const priceId = await getOrCreatePriceId(stripe, {
        productId,
        lookupKey: seed.lookupKey,
        unitAmount: amount,
        interval: seed.interval,
        currency: plan.currency,
      });

      if (seed.interval === 'month') {
        await db
          .update(plans)
          .set({ stripePriceIdMonthly: priceId, updatedAt: new Date() })
          .where(eq(plans.id, plan.id));
      } else {
        await db
          .update(plans)
          .set({ stripePriceIdYearly: priceId, updatedAt: new Date() })
          .where(eq(plans.id, plan.id));
      }
      console.log(`Plan '${code}': ${seed.interval}ly price ${priceId} (lookup_key=${seed.lookupKey})`);
    }
  }
}

async function main(): Promise<void> {
  const config = new ConfigService();
  const secretKey = config.get<string>('STRIPE_SECRET_KEY');
  if (!secretKey) {
    console.error('STRIPE_SECRET_KEY is not set — cannot talk to Stripe. Set it in .env and re-run.');
    process.exit(1);
  }

  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION });
  const db = createDrizzleClient(config);

  try {
    console.log('Setting up Stripe products/prices for pro/business...');
    await setupStripeProducts(db, stripe);
    console.log('Done. Re-running is a no-op.');
    process.exit(0);
  } catch (error) {
    console.error('Stripe product/price setup failed:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
