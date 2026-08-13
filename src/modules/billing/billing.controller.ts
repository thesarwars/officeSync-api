import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { eq, and, isNull, isNotNull, desc, sql } from 'drizzle-orm';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import type Stripe from 'stripe';

import { Inject } from '@nestjs/common';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { CurrentTenant, Public, Roles } from '../../common/decorators';
import { RolesGuard } from '../../common/guards/roles.guard';
import { plans, invoices } from './schema/billing.schema';
import { BillingService } from './billing.service';
import { EntitlementsService, type UsageSnapshot } from './entitlements.service';
import { StripeService } from './stripe.service';
import { WebhookService } from './webhook.service';
import { CreateCheckoutDto } from './dto/create-checkout.dto';

/**
 * Billing reads (EPIC-03, STORY-022): the active workspace's plan, its usage
 * vs limits, and the plan catalog. Also owns the EPIC-04 Stripe actions —
 * checkout, billing portal, invoice history, and the webhook that keeps
 * `subscriptions`/`invoices` in sync with Stripe. All tenant-scoped by the JWT
 * except the webhook, which Stripe calls unauthenticated and verifies by
 * signature instead.
 */
@ApiTags('Billing')
@ApiBearerAuth()
@Controller('billing')
export class BillingController {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly billingService: BillingService,
    private readonly entitlements: EntitlementsService,
    private readonly stripeService: StripeService,
    private readonly webhookService: WebhookService,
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
        discountPercent: plans.discountPercent,
        currency: plans.currency,
        limits: plans.limits,
      })
      .from(plans)
      // Only offer plans that are active, not deleted, AND carry a limits set —
      // an active plan with a null `limits` jsonb can neither drive a card nor
      // enforce entitlements, so it must never appear in the upgrade catalog.
      // The back office can create such a plan (limits are optional there so a
      // tier can be drafted before it is priced), which is exactly what this
      // filter is for.
      .where(and(eq(plans.active, true), isNull(plans.deletedAt), isNotNull(plans.limits)))
      // Explicit tier order (free → pro → business → enterprise). Ordering by
      // price alone ties Free and Enterprise (both $0) and lets Enterprise sort
      // to the front; the card layout wants the ladder low→high with the
      // custom/negotiated tier last. Unknown codes sort after the known ladder.
      .orderBy(
        sql`case ${plans.code} when 'free' then 0 when 'pro' then 1 when 'business' then 2 when 'enterprise' then 3 else 4 end`,
      );
  }

  @Post('checkout')
  @UseGuards(RolesGuard)
  @Roles('owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start a Stripe Checkout session (STORY-023)',
    description: 'Upgrades the workspace to Pro or Business via a hosted Stripe Checkout session. Owner only.',
  })
  @ApiResponse({ status: 200, description: 'Checkout session URL' })
  @ApiResponse({ status: 400, description: 'Unknown plan, or the plan has no Stripe price for that interval' })
  @ApiResponse({ status: 403, description: 'Caller is not the workspace owner' })
  async createCheckoutSession(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateCheckoutDto,
  ): Promise<{ url: string }> {
    const [plan] = await this.db
      .select()
      .from(plans)
      .where(and(eq(plans.code, dto.planCode), eq(plans.active, true), isNull(plans.deletedAt)))
      .limit(1);

    if (!plan) {
      throw new BadRequestException(`Unknown plan: ${dto.planCode}`);
    }

    const priceId = dto.interval === 'month' ? plan.stripePriceIdMonthly : plan.stripePriceIdYearly;
    if (!priceId) {
      throw new BadRequestException(
        `Plan '${dto.planCode}' has no Stripe price configured for interval '${dto.interval}'`,
      );
    }

    const customerId = await this.stripeService.getOrCreateCustomer(tenantId);
    const url = await this.stripeService.createCheckoutSession({ tenantId, customerId, priceId });
    return { url };
  }

  @Post('portal')
  @UseGuards(RolesGuard)
  @Roles('owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start a Stripe Billing Portal session (STORY-026)',
    description: "Lets the workspace owner manage their payment method/subscription in Stripe's hosted portal.",
  })
  @ApiResponse({ status: 200, description: 'Billing portal session URL' })
  @ApiResponse({ status: 403, description: 'Caller is not the workspace owner' })
  async createPortalSession(@CurrentTenant() tenantId: string): Promise<{ url: string }> {
    const customerId = await this.stripeService.getOrCreateCustomer(tenantId);
    const url = await this.stripeService.createPortalSession({ customerId });
    return { url };
  }

  @Get('invoices')
  @UseGuards(RolesGuard)
  @Roles('owner', 'admin')
  @ApiOperation({
    summary: 'Invoice history (STORY-025)',
    description: "The workspace's Stripe invoices, most recent first.",
  })
  @ApiResponse({ status: 200, description: 'Invoice list' })
  @ApiResponse({ status: 403, description: 'Caller is not an owner/admin of the workspace' })
  async getInvoices(@CurrentTenant() tenantId: string) {
    return this.db
      .select({
        id: invoices.id,
        amountDue: invoices.amountDue,
        amountPaid: invoices.amountPaid,
        currency: invoices.currency,
        status: invoices.status,
        billingReason: invoices.billingReason,
        hostedInvoiceUrl: invoices.hostedInvoiceUrl,
        invoicePdfUrl: invoices.invoicePdfUrl,
        paidAt: invoices.paidAt,
        createdAt: invoices.createdAt,
      })
      .from(invoices)
      .where(and(eq(invoices.tenantId, tenantId), isNull(invoices.deletedAt)))
      .orderBy(desc(invoices.createdAt));
  }

  @Get('payment-method')
  @UseGuards(RolesGuard)
  @Roles('owner', 'admin')
  @ApiOperation({
    summary: 'Default payment method (STORY-026)',
    description: "The card on the workspace's Stripe customer, read live. `null` when none is on file.",
  })
  @ApiResponse({ status: 200, description: 'Card on file (or null)' })
  @ApiResponse({ status: 403, description: 'Caller is not an owner/admin of the workspace' })
  async getPaymentMethod(@CurrentTenant() tenantId: string) {
    // Read-only: resolve the existing customer, never create one on a GET.
    const sub = await this.billingService.getSubscription(tenantId);
    if (!sub?.stripeCustomerId) return { card: null };
    const card = await this.stripeService.getDefaultCard(sub.stripeCustomerId);
    return { card };
  }

  @Public()
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Stripe webhook (STORY-024)',
    description:
      'Receives and applies Stripe billing events. Unauthenticated (Stripe cannot send a bearer token) — ' +
      'verified instead by the `Stripe-Signature` header against STRIPE_WEBHOOK_SECRET.',
  })
  @ApiResponse({
    status: 200,
    description: 'Event verified and applied (or already-processed / tenant-less, and skipped)',
  })
  @ApiResponse({ status: 400, description: 'Missing or invalid Stripe-Signature' })
  async handleWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string,
  ): Promise<{ received: boolean }> {
    if (!req.rawBody || !signature) {
      throw new BadRequestException('Invalid signature');
    }

    let event: Stripe.Event;
    try {
      event = this.stripeService.constructEvent(req.rawBody, signature);
    } catch {
      throw new BadRequestException('Invalid signature');
    }

    await this.webhookService.handleEvent(event);
    return { received: true };
  }
}
