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
import { plans, invoices, type Plan } from './schema/billing.schema';
import { BillingService } from './billing.service';
import { EntitlementsService, type UsageSnapshot } from './entitlements.service';
import { StripeService } from './stripe.service';
import { WebhookService } from './webhook.service';
import { CreateCheckoutDto } from './dto/create-checkout.dto';
import { ChangePlanDto } from './dto/change-plan.dto';
import { BILLING_CODES, BillingStateException } from './billing.exceptions';

/**
 * Billing reads (EPIC-03, STORY-022): the active workspace's plan, its usage
 * vs limits, and the plan catalog. Also owns the EPIC-04 Stripe actions —
 * checkout, billing portal, invoice history, and the webhook that keeps
 * `subscriptions`/`invoices` in sync with Stripe. All tenant-scoped by the JWT
 * except the webhook, which Stripe calls unauthenticated and verifies by
 * signature instead.
 *
 * EPIC-07 adds the lifecycle half — change plan, cancel, resume — around one
 * invariant: **a workspace has at most one live Stripe subscription**. Checkout
 * is the only endpoint that may create one and refuses to run when one exists;
 * every other paid transition mutates the subscription already there. Without
 * that split, "upgrade" meant a second Checkout Session, which meant a second
 * subscription and a customer billed twice.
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
      // Whether a Stripe subscription backs this plan, so the client knows to
      // offer change-plan/cancel rather than checkout. `status` cannot answer it:
      // a Free workspace is `active` too. The id itself is not exposed — the
      // client never needs it, and the endpoints re-verify against Stripe anyway.
      hasStripeSubscription: Boolean(sub?.stripeSubscriptionId),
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
    return (
      this.db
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
        )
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
    const { priceId } = await this.resolvePlanPrice(dto.planCode, dto.interval);
    const customerId = await this.stripeService.getOrCreateCustomer(tenantId);

    // The invariant, enforced against Stripe rather than our own row (EPIC-07,
    // STORY-040). `subscriptions.tenant_id` is UNIQUE, so a duplicate created by
    // the old behaviour overwrote the id it should have been detected by — only
    // Stripe still knows the first subscription exists.
    const existing = await this.stripeService.getLiveSubscription(customerId);
    if (existing) {
      throw new BillingStateException(
        BILLING_CODES.subscriptionExists,
        'This workspace already has an active subscription. Change your plan instead of starting a new checkout.',
      );
    }

    const url = await this.stripeService.createCheckoutSession({ tenantId, customerId, priceId });
    return { url };
  }

  @Post('change-plan')
  @UseGuards(RolesGuard)
  @Roles('owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Move the existing subscription to another plan (STORY-041)',
    description:
      "Re-prices the workspace's existing Stripe subscription. An upgrade is invoiced immediately at the " +
      'prorated difference; a downgrade credits the unused time against the next invoice. Owner only.',
  })
  @ApiResponse({ status: 200, description: 'Plan changed' })
  @ApiResponse({ status: 400, description: 'Unknown plan, or the plan has no Stripe price for that interval' })
  @ApiResponse({ status: 403, description: 'Caller is not the workspace owner' })
  @ApiResponse({ status: 409, description: 'No live subscription to change, or already on that plan' })
  async changePlan(
    @CurrentTenant() tenantId: string,
    @Body() dto: ChangePlanDto,
  ): Promise<{ planCode: string; interval: 'month' | 'year'; status: string; direction: 'upgrade' | 'downgrade' }> {
    const { plan, priceId } = await this.resolvePlanPrice(dto.planCode, dto.interval);
    const subscription = await this.requireLiveSubscription(tenantId);

    const currentPrice = subscription.items.data[0]?.price;
    if (currentPrice?.id === priceId) {
      throw new BillingStateException(
        BILLING_CODES.alreadyOnPlan,
        `This workspace is already on ${plan.name} billed ${dto.interval}ly.`,
      );
    }

    // Direction is computed from money, not from the tier ladder: Pro-yearly →
    // Business-monthly moves one step up the ladder but more than doubles the
    // annual bill, and Pro-monthly → Pro-yearly does not move on the ladder at
    // all while lowering it. A ladder comparison would credit customers who
    // should be charged.
    const direction =
      this.annualizedAmount(this.planAmount(plan, dto.interval), dto.interval) >
      this.annualizedAmount(currentPrice?.unit_amount ?? 0, currentPrice?.recurring?.interval)
        ? 'upgrade'
        : 'downgrade';

    // A change of interval always settles now even when it reads as a downgrade:
    // switching monthly → yearly restarts the billing cycle, and the year it
    // starts has to be paid for rather than deferred to a "next invoice" that the
    // change itself just moved twelve months away.
    const intervalChanged = currentPrice?.recurring?.interval !== dto.interval;

    const updated = await this.stripeService.changeSubscriptionPlan({
      subscription,
      priceId,
      invoiceImmediately: direction === 'upgrade' || intervalChanged,
    });

    // The `customer.subscription.updated` webhook is what writes the new plan to
    // our tables; returning Stripe's own view means the client is not told the
    // change landed before Stripe agrees it did.
    return { planCode: dto.planCode, interval: dto.interval, status: updated.status, direction };
  }

  @Post('cancel')
  @UseGuards(RolesGuard)
  @Roles('owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel the subscription at the period end (STORY-042)',
    description:
      'Schedules the workspace subscription to stop renewing. Access continues until the paid period ends, ' +
      'and the cancellation can be reversed with /billing/resume until then. Owner only.',
  })
  @ApiResponse({ status: 200, description: 'Cancellation scheduled' })
  @ApiResponse({ status: 403, description: 'Caller is not the workspace owner' })
  @ApiResponse({ status: 409, description: 'No live subscription to cancel' })
  async cancelSubscription(
    @CurrentTenant() tenantId: string,
  ): Promise<{ cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null }> {
    const subscription = await this.requireLiveSubscription(tenantId);
    const updated = await this.stripeService.setCancelAtPeriodEnd(subscription.id, true);
    return { cancelAtPeriodEnd: updated.cancel_at_period_end, currentPeriodEnd: this.periodEndOf(updated) };
  }

  @Post('resume')
  @UseGuards(RolesGuard)
  @Roles('owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Undo a scheduled cancellation (STORY-042)',
    description: 'Clears `cancel_at_period_end` so the subscription renews as normal. Owner only.',
  })
  @ApiResponse({ status: 200, description: 'Cancellation cleared' })
  @ApiResponse({ status: 403, description: 'Caller is not the workspace owner' })
  @ApiResponse({ status: 409, description: 'No live subscription, or it is not scheduled to cancel' })
  async resumeSubscription(
    @CurrentTenant() tenantId: string,
  ): Promise<{ cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null }> {
    const subscription = await this.requireLiveSubscription(tenantId);

    if (!subscription.cancel_at_period_end) {
      throw new BillingStateException(
        BILLING_CODES.notScheduledToCancel,
        'This subscription is not scheduled to cancel, so there is nothing to resume.',
      );
    }

    const updated = await this.stripeService.setCancelAtPeriodEnd(subscription.id, false);
    return { cancelAtPeriodEnd: updated.cancel_at_period_end, currentPeriodEnd: this.periodEndOf(updated) };
  }

  /**
   * The active, non-deleted plan row and the Stripe price id for `interval`.
   * Shared by checkout and change-plan so the two can never disagree about which
   * price a plan means.
   */
  private async resolvePlanPrice(
    planCode: string,
    interval: 'month' | 'year',
  ): Promise<{ plan: Plan; priceId: string }> {
    const [plan] = await this.db
      .select()
      .from(plans)
      .where(and(eq(plans.code, planCode), eq(plans.active, true), isNull(plans.deletedAt)))
      .limit(1);

    if (!plan) {
      throw new BadRequestException(`Unknown plan: ${planCode}`);
    }

    const priceId = interval === 'month' ? plan.stripePriceIdMonthly : plan.stripePriceIdYearly;
    if (!priceId) {
      throw new BadRequestException(`Plan '${planCode}' has no Stripe price configured for interval '${interval}'`);
    }

    return { plan, priceId };
  }

  /**
   * The workspace's live Stripe subscription, or a 409 pointing the caller at
   * checkout. Resolving the customer first is safe: `getOrCreateCustomer` only
   * creates a Customer record, which costs nothing and bills nothing.
   */
  private async requireLiveSubscription(tenantId: string) {
    const customerId = await this.stripeService.getOrCreateCustomer(tenantId);
    const subscription = await this.stripeService.getLiveSubscription(customerId);

    if (!subscription) {
      throw new BillingStateException(
        BILLING_CODES.noSubscription,
        'This workspace has no active subscription. Start one from the plan chooser first.',
      );
    }

    return subscription;
  }

  /** A plan's price in cents for the given interval. */
  private planAmount(plan: Plan, interval: 'month' | 'year'): number {
    return (interval === 'year' ? plan.priceAmountYearly : plan.priceAmount) ?? 0;
  }

  /** Cents per year, so prices on different intervals are comparable. */
  private annualizedAmount(amount: number, interval: string | null | undefined): number {
    return interval === 'year' ? amount : amount * 12;
  }

  /**
   * A subscription's current period end as an ISO string. Stripe moved this onto
   * the subscription *item* (the subscription-level field is gone in the pinned
   * API version), which is also where `WebhookService.onSubscriptionEvent` reads it.
   */
  private periodEndOf(subscription: { items: { data: { current_period_end?: number }[] } }): string | null {
    const end = subscription.items.data[0]?.current_period_end;
    return end ? new Date(end * 1000).toISOString() : null;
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
        planName: invoices.planName,
        invoiceNumber: invoices.invoiceNumber,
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
    description:
      "The method the workspace's Stripe customer is billed on, read live. `null` when none is on file. " +
      'Not necessarily a card — Stripe Link carries an email instead.',
  })
  @ApiResponse({ status: 200, description: 'Payment method on file (or null)' })
  @ApiResponse({ status: 403, description: 'Caller is not an owner/admin of the workspace' })
  async getPaymentMethod(@CurrentTenant() tenantId: string) {
    // Read-only: resolve the existing customer, never create one on a GET.
    const sub = await this.billingService.getSubscription(tenantId);
    if (!sub?.stripeCustomerId) return { paymentMethod: null };
    const paymentMethod = await this.stripeService.getDefaultPaymentMethod(sub.stripeCustomerId);
    return { paymentMethod };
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
