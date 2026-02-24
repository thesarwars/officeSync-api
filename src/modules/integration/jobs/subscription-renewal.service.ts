import { Injectable, Inject, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { and, eq, lte, gte, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { msSubscriptions } from '../../../schema';
import { IntegrationService } from '../integration.service';

/**
 * Subscription Renewal Service
 * Cron job that periodically renews Microsoft Graph webhook subscriptions
 * before they expire. MS Graph subscriptions have a max lifetime of ~3 days
 * for mail/calendar resources, so this runs every 12 hours to catch them.
 */
@Injectable()
export class SubscriptionRenewalService {
  private readonly logger = new Logger(SubscriptionRenewalService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private db: Database,
    private integrationService: IntegrationService,
  ) {}

  /**
   * Renew subscriptions expiring within the next 24 hours
   * Runs every 12 hours to ensure subscriptions never silently expire
   */
  @Cron(CronExpression.EVERY_12_HOURS)
  async handleSubscriptionRenewal(): Promise<void> {
    this.logger.log('[SubscriptionRenewal] Starting subscription renewal check');

    try {
      const now = new Date();
      const expiryThreshold = new Date(now.getTime() + 24 * 60 * 60 * 1000); // 24 hours from now

      // Find active subscriptions expiring within the next 24 hours
      const expiringSubscriptions = await this.db
        .select()
        .from(msSubscriptions)
        .where(
          and(
            eq(msSubscriptions.status, 'active'),
            lte(msSubscriptions.expiresAt, expiryThreshold),
            gte(msSubscriptions.expiresAt, now), // Not yet expired
            isNull(msSubscriptions.deletedAt),
          ),
        );

      if (expiringSubscriptions.length === 0) {
        this.logger.log('[SubscriptionRenewal] No subscriptions expiring soon');
        return;
      }

      this.logger.log(`[SubscriptionRenewal] Found ${expiringSubscriptions.length} subscription(s) to renew`);

      let renewed = 0;
      let failed = 0;

      for (const subscription of expiringSubscriptions) {
        try {
          await this.integrationService.renewSubscription(subscription.subscriptionId);
          renewed++;
          this.logger.debug(
            `[SubscriptionRenewal] Renewed subscription ${subscription.subscriptionId} for user ${subscription.userId}`,
          );
        } catch (error: unknown) {
          failed++;
          const errMsg = error instanceof Error ? error.message : String(error);
          this.logger.error(
            `[SubscriptionRenewal] Failed to renew subscription ${subscription.subscriptionId}: ${errMsg}`,
          );

          // If renewal fails, mark as expired so we don't keep retrying a dead subscription
          try {
            await this.db
              .update(msSubscriptions)
              .set({ status: 'expired', updatedAt: new Date() })
              .where(eq(msSubscriptions.id, subscription.id));
          } catch (dbError: unknown) {
            const dbStack = dbError instanceof Error ? dbError.stack : undefined;
            this.logger.error(
              `[SubscriptionRenewal] Failed to mark subscription ${subscription.subscriptionId} as expired`,
              dbStack,
            );
          }
        }
      }

      this.logger.log(
        `[SubscriptionRenewal] Completed: ${renewed} renewed, ${failed} failed out of ${expiringSubscriptions.length}`,
      );
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`[SubscriptionRenewal] Cron job failed: ${errMsg}`, stack);
    }
  }

  /**
   * Clean up already-expired subscriptions
   * Runs daily to mark stale subscriptions that were missed
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async handleExpiredSubscriptionCleanup(): Promise<void> {
    this.logger.log('[SubscriptionCleanup] Starting expired subscription cleanup');

    try {
      const now = new Date();

      // Find active subscriptions that have already expired
      const expiredSubscriptions = await this.db
        .select()
        .from(msSubscriptions)
        .where(
          and(
            eq(msSubscriptions.status, 'active'),
            lte(msSubscriptions.expiresAt, now),
            isNull(msSubscriptions.deletedAt),
          ),
        );

      if (expiredSubscriptions.length === 0) {
        this.logger.log('[SubscriptionCleanup] No expired subscriptions found');
        return;
      }

      for (const subscription of expiredSubscriptions) {
        await this.db
          .update(msSubscriptions)
          .set({ status: 'expired', updatedAt: new Date() })
          .where(eq(msSubscriptions.id, subscription.id));
      }

      this.logger.log(`[SubscriptionCleanup] Marked ${expiredSubscriptions.length} subscription(s) as expired`);
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`[SubscriptionCleanup] Cleanup failed: ${errMsg}`, stack);
    }
  }
}
