import { Injectable, Inject } from '@nestjs/common';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { subscriptions, plans, Subscription } from './schema/billing.schema';
import { FREE_LIMITS } from './plan-limits.constants';
@Injectable()
export class BillingService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Provision the starting subscription for a new workspace: the **Free** plan,
   * `active`, with no trial window.
   *
   * This replaces `createTrialSubscription`. The old path created (or lazily
   * re-created) an inactive `trial` plan carrying Pro-equivalent limits and gave
   * every new workspace 30 days on it. The trial plan has been removed outright —
   * see `drizzle/0030_remove_trial_plan.sql`, which repoints the subscriptions
   * that were on it — so Free is now what a workspace starts on and stays on
   * until it upgrades through Stripe.
   *
   * The `free` row is seeded by migration `0029_seed_plans.sql`. It is recreated
   * here from FREE_LIMITS if a database somehow lacks it, because a missing plan
   * row would otherwise make onboarding fail on the NOT NULL `plan_id` — the same
   * self-healing the trial path had, pointed at a plan that is now real and public.
   */
  async createDefaultSubscription(tenantId: string, tx?: DbTransaction): Promise<Subscription> {
    this.logger.log(`Creating free subscription for tenant: ${tenantId}`);

    const executor: DbExecutor = tx ?? this.db;

    let freePlan = await executor.query.plans.findFirst({
      where: and(eq(plans.code, 'free'), isNull(plans.deletedAt)),
    });

    if (!freePlan) {
      this.logger.warn('No `free` plan row found — recreating it from FREE_LIMITS');
      [freePlan] = await executor
        .insert(plans)
        .values({
          name: 'Free',
          code: 'free',
          priceAmount: 0,
          priceAmountYearly: 0,
          currency: 'USD',
          interval: 'month',
          maxUsers: FREE_LIMITS.maxUsers,
          limits: FREE_LIMITS,
          active: true,
        })
        .returning();
    }

    const now = new Date();

    // DO NOTHING, not DO UPDATE. `subscriptions.tenant_id` is unique, so a conflict
    // means this workspace already has a subscription — possibly a paid one. The trial
    // version of this method reset the row to `trial` on conflict, which was harmless
    // only because it could not run against a paying tenant; downgrading an existing
    // subscription to Free would not be. The existing row is returned untouched.
    const [inserted] = await executor
      .insert(subscriptions)
      .values({
        tenantId,
        planId: freePlan.id,
        status: 'active',
        currentPeriodStart: now,
        // Free never renews and never ends, so there is no period end and no trial end.
        currentPeriodEnd: null,
        trialEnd: null,
      })
      .onConflictDoNothing({ target: subscriptions.tenantId })
      .returning();

    if (inserted) {
      this.logger.log(`Free subscription created for tenant: ${tenantId}`);
      return inserted;
    }

    const existing = await executor.query.subscriptions.findFirst({
      where: eq(subscriptions.tenantId, tenantId),
    });
    // Unreachable in practice: the insert conflicted, so the row exists. Kept as an
    // explicit failure rather than a non-null assertion on a cross-connection read.
    if (!existing) {
      throw new Error(`Subscription upsert for tenant ${tenantId} conflicted but no row could be read back`);
    }

    this.logger.log(`Tenant ${tenantId} already has a subscription — left as is`);
    return existing;
  }

  /**
   * Get subscription for tenant
   */
  async getSubscription(tenantId: string): Promise<Subscription | null> {
    const [subscription] = await this.db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.tenantId, tenantId), isNull(subscriptions.deletedAt)))
      .limit(1);

    return subscription || null;
  }
}
