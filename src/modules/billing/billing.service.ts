import { Injectable, Inject } from '@nestjs/common';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { subscriptions, plans, Subscription } from './schema/billing.schema';
import { TRIAL_LIMITS } from './plan-limits.constants';
@Injectable()
export class BillingService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Create trial subscription for new tenant
   * Creates subscription without requiring a plan (trial status)
   */
  async createTrialSubscription(tenantId: string, tx?: DbTransaction): Promise<Subscription> {
    this.logger.log(`Creating trial subscription for tenant: ${tenantId}`);

    const executor: DbExecutor = tx ?? this.db;

    const trialEndDate = new Date();
    trialEndDate.setDate(trialEndDate.getDate() + 30); // 30 days trial

    // Get or create the trial plan. It carries real (Pro-equivalent) limits so a
    // new workspace gets a genuine trial instead of silently resolving to Free,
    // and is kept inactive so it never shows in the public plan catalog. An older
    // trial row created before limits existed is healed to carry them.
    let defaultPlan = await executor.query.plans.findFirst({
      where: and(eq(plans.code, 'trial'), isNull(plans.deletedAt)),
    });

    if (!defaultPlan) {
      this.logger.log('Creating trial plan');
      [defaultPlan] = await executor
        .insert(plans)
        .values({
          name: 'Trial Plan',
          code: 'trial',
          priceAmount: 0,
          currency: 'USD',
          interval: 'month',
          maxUsers: TRIAL_LIMITS.maxUsers,
          limits: TRIAL_LIMITS,
          active: false,
        })
        .returning();
    } else if (!defaultPlan.limits) {
      [defaultPlan] = await executor
        .update(plans)
        .set({ limits: TRIAL_LIMITS, maxUsers: TRIAL_LIMITS.maxUsers, active: false, updatedAt: new Date() })
        .where(eq(plans.id, defaultPlan.id))
        .returning();
    }

    const now = new Date();

    const [subscription] = await executor
      .insert(subscriptions)
      .values({
        tenantId,
        planId: defaultPlan.id,
        status: 'trial',
        currentPeriodStart: now,
        currentPeriodEnd: trialEndDate,
        trialEnd: trialEndDate,
      })
      .onConflictDoUpdate({
        target: subscriptions.tenantId,
        set: {
          status: 'trial',
          trialEnd: trialEndDate,
          currentPeriodEnd: trialEndDate,
          updatedAt: now,
        },
      })
      .returning();

    this.logger.log(`Trial subscription created for tenant: ${tenantId}`);
    return subscription;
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

  /**
   * Check if subscription is in trial
   */
  async isInTrial(tenantId: string): Promise<boolean> {
    const subscription = await this.getSubscription(tenantId);

    if (!subscription || subscription.status !== 'trial') {
      return false;
    }

    if (!subscription.trialEnd) {
      return true; // Trial with no end date
    }

    return new Date() < subscription.trialEnd;
  }
}
