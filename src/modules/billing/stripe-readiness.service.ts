import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { plans } from './schema/billing.schema';
import { isStripeConfigured } from './stripe.constants';

/** Plans a customer can buy without talking to sales. Free has no price; Enterprise is negotiated. */
const SELF_SERVE_PLAN_CODES = ['pro', 'business'];

/**
 * StripeReadinessService (EPIC-07, STORY-039)
 *
 * Says at boot whether this environment can actually sell anything.
 *
 * `plans.stripe_price_id_*` is **per environment** — the ids differ between Stripe
 * accounts and between live and test mode, so `0029_seed_plans.sql` deliberately
 * excludes those columns from its update set and only `scripts/setup-stripe-products.ts`
 * writes them. The failure mode that produced this service: the script had been run
 * against a developer database and nowhere else, so every deployed environment held
 * `NULL` and the first customer to click Upgrade got
 * `Plan 'pro' has no Stripe price configured for interval 'month'` — a 400 that looked
 * like an application bug and was really an unrun setup step.
 *
 * Deliberately **advisory**: it logs, it never throws. A misconfigured billing catalog
 * must not stop the rest of the product from booting, and refusing to start would turn
 * a broken upgrade button into an outage. It also makes **no network call** — the check
 * has to be as cheap and as reliable as reading a table, or it becomes a boot-time
 * dependency on Stripe's availability.
 */
@Injectable()
export class StripeReadinessService implements OnApplicationBootstrap {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly config: ConfigService,
    private readonly logger: Logger,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!isStripeConfigured(this.config.get<string>('STRIPE_SECRET_KEY'))) {
      this.logger.warn(
        'Stripe is not configured (STRIPE_SECRET_KEY unset or placeholder) — checkout, plan changes and ' +
          'cancellation are unavailable in this environment.',
      );
      return;
    }

    const unwired = await this.unwiredPlans();

    if (unwired.length === 0) {
      this.logger.log(
        `Stripe billing ready: ${SELF_SERVE_PLAN_CODES.join(', ')} have prices for every listed interval`,
      );
      return;
    }

    this.logger.error(
      `Stripe billing is NOT ready. ${unwired.join('; ')}. ` +
        'Customers will see "has no Stripe price configured" when they try to upgrade. ' +
        "Fix with: pnpm db:setup:stripe (run it against THIS environment's database, with THIS environment's key).",
    );
  }

  /**
   * One human-readable line per self-serve plan that cannot be checked out, or an
   * empty array when the catalog is complete.
   *
   * A plan is only faulted for a **yearly** price when it actually lists a yearly
   * amount — Business shipped without one on purpose, and reporting that as a
   * misconfiguration every boot would train operators to ignore the message.
   */
  private async unwiredPlans(): Promise<string[]> {
    const rows = await this.db
      .select({
        code: plans.code,
        priceAmountYearly: plans.priceAmountYearly,
        productId: plans.stripeProductId,
        monthly: plans.stripePriceIdMonthly,
        yearly: plans.stripePriceIdYearly,
      })
      .from(plans)
      .where(and(eq(plans.active, true), isNull(plans.deletedAt), isNotNull(plans.limits)));

    const problems: string[] = [];

    for (const code of SELF_SERVE_PLAN_CODES) {
      const row = rows.find((r) => r.code === code);
      if (!row) {
        problems.push(`plan '${code}' is missing from the catalog (run pnpm db:seed:plans)`);
        continue;
      }

      const missing: string[] = [];
      if (!row.productId) missing.push('product');
      if (!row.monthly) missing.push('monthly price');
      if (row.priceAmountYearly !== null && !row.yearly) missing.push('yearly price');

      if (missing.length > 0) {
        problems.push(`plan '${code}' has no ${missing.join(' and no ')}`);
      }
    }

    return problems;
  }
}
