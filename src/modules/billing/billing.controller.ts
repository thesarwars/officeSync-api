import { Controller, Get } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { eq, and, isNull, asc } from 'drizzle-orm';

import { Inject } from '@nestjs/common';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { CurrentTenant } from '../../common/decorators';
import { plans } from './schema/billing.schema';
import { BillingService } from './billing.service';
import { EntitlementsService, type UsageSnapshot } from './entitlements.service';

/**
 * Billing reads (EPIC-03, STORY-022): the active workspace's plan, its usage
 * vs limits, and the plan catalog. Thin reads over EntitlementsService + plans;
 * the checkout/upgrade action itself is EPIC-04. All tenant-scoped by the JWT.
 */
@ApiTags('Billing')
@ApiBearerAuth()
@Controller('billing')
export class BillingController {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly billingService: BillingService,
    private readonly entitlements: EntitlementsService,
  ) {}

  @Get('subscription')
  @ApiOperation({ summary: 'Current subscription', description: 'The workspace plan + status (Free if none).' })
  @ApiResponse({ status: 200, description: 'Subscription resolved' })
  async getSubscription(@CurrentTenant() tenantId: string) {
    const sub = await this.billingService.getSubscription(tenantId);
    const limits = await this.entitlements.getLimits(tenantId);

    // Resolve the plan the subscription points at; a workspace with none is Free.
    let planCode = 'free';
    let planName = 'Free';
    if (sub) {
      const [plan] = await this.db.select().from(plans).where(eq(plans.id, sub.planId)).limit(1);
      if (plan) {
        planCode = plan.code;
        planName = plan.name;
      }
    }

    return {
      planCode,
      planName,
      status: sub?.status ?? 'none',
      currentPeriodEnd: sub?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
      limits,
    };
  }

  @Get('usage')
  @ApiOperation({ summary: 'Usage vs limits', description: 'Current usage per resource against the plan limits.' })
  @ApiResponse({ status: 200, description: 'Usage snapshot' })
  async getUsage(@CurrentTenant() tenantId: string): Promise<UsageSnapshot> {
    return this.entitlements.getUsage(tenantId);
  }

  @Get('plans')
  @ApiOperation({
    summary: 'Plan catalog',
    description: 'Active plans with pricing + limits, for the upgrade chooser.',
  })
  @ApiResponse({ status: 200, description: 'Plans list' })
  async getPlans() {
    return this.db
      .select({
        code: plans.code,
        name: plans.name,
        priceAmount: plans.priceAmount,
        priceAmountYearly: plans.priceAmountYearly,
        currency: plans.currency,
        limits: plans.limits,
      })
      .from(plans)
      .where(and(eq(plans.active, true), isNull(plans.deletedAt)))
      .orderBy(asc(plans.priceAmount));
  }
}
