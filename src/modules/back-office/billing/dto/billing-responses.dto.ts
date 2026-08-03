import { ApiProperty } from '@nestjs/swagger';

import { planIntervalEnum } from '../../../billing/schema/billing.schema';
import { tenantStatusEnum } from '../../../tenant/schema/tenant.schema';
import { SUBSCRIPTION_OVERVIEW_STATUS_VALUES } from './list-subscriptions.dto';

/**
 * Swagger response classes for the STORY-029/032 back-office billing routes.
 *
 * `SubscriptionOverviewService`/`BillingEventsService` return plain interfaces, not class
 * instances — `TransformInterceptor` never runs `class-transformer` over the payload, so a
 * structurally-compatible plain object satisfies these classes at the type level without an
 * explicit `new X()`/`plainToInstance`. These classes exist purely so `@ApiResponse({ type })`
 * has something concrete to point at for the generated client (`client/` reads `/docs`).
 */

/** Pagination metadata, matching `common/dto/pagination.dto.ts#createPaginatedResponse`. */
export class PaginationMetaDto {
  @ApiProperty({ description: 'Current page (1-based)' })
  page: number;

  @ApiProperty({ description: 'Items per page' })
  limit: number;

  @ApiProperty({ description: 'Total matching items across all pages' })
  total: number;

  @ApiProperty({ description: 'Total number of pages' })
  totalPages: number;

  @ApiProperty()
  hasNextPage: boolean;

  @ApiProperty()
  hasPreviousPage: boolean;
}

export class SubscriptionOverviewRowDto {
  @ApiProperty()
  tenantId: string;

  @ApiProperty()
  workspaceName: string;

  @ApiProperty({ enum: tenantStatusEnum.enumValues })
  tenantStatus: (typeof tenantStatusEnum.enumValues)[number];

  @ApiProperty()
  planCode: string;

  @ApiProperty()
  planName: string;

  @ApiProperty({ enum: SUBSCRIPTION_OVERVIEW_STATUS_VALUES })
  subscriptionStatus: (typeof SUBSCRIPTION_OVERVIEW_STATUS_VALUES)[number];

  @ApiProperty({ enum: planIntervalEnum.enumValues, nullable: true })
  interval: (typeof planIntervalEnum.enumValues)[number] | null;

  @ApiProperty({ nullable: true })
  currentPeriodStart: Date | null;

  @ApiProperty({ nullable: true })
  currentPeriodEnd: Date | null;

  @ApiProperty()
  cancelAtPeriodEnd: boolean;

  @ApiProperty({ description: 'List price per month in cents — never invoiced revenue. 0 for Free.' })
  normalizedMonthlyAmountCents: number;

  @ApiProperty()
  currency: string;

  @ApiProperty()
  hasLimitsOverride: boolean;

  @ApiProperty({ nullable: true })
  stripeCustomerId: string | null;

  @ApiProperty({ nullable: true })
  stripeSubscriptionId: string | null;

  @ApiProperty()
  memberCount: number;

  @ApiProperty()
  guestCount: number;

  @ApiProperty({ nullable: true })
  payerEmail: string | null;

  @ApiProperty({ nullable: true })
  payerName: string | null;

  @ApiProperty()
  createdAt: Date;
}

export class SubscriptionOverviewListResponseDto {
  @ApiProperty({ type: [SubscriptionOverviewRowDto] })
  data: SubscriptionOverviewRowDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta: PaginationMetaDto;
}

export class SubscriptionOverviewStatusCountDto {
  @ApiProperty({ enum: SUBSCRIPTION_OVERVIEW_STATUS_VALUES })
  status: (typeof SUBSCRIPTION_OVERVIEW_STATUS_VALUES)[number];

  @ApiProperty()
  count: number;
}

export class SubscriptionOverviewPlanCountDto {
  @ApiProperty()
  planCode: string;

  @ApiProperty()
  planName: string;

  @ApiProperty()
  count: number;
}

/** Grouped by `currency` — money is never summed across currencies (EPIC-06). */
export class SubscriptionOverviewCurrencyAmountDto {
  @ApiProperty()
  currency: string;

  @ApiProperty()
  amountCents: number;

  @ApiProperty()
  organizations: number;
}

export class SubscriptionOverviewSummaryDto {
  @ApiProperty()
  totalOrganizations: number;

  @ApiProperty({ type: [SubscriptionOverviewStatusCountDto] })
  byStatus: SubscriptionOverviewStatusCountDto[];

  @ApiProperty({ type: [SubscriptionOverviewPlanCountDto] })
  byPlan: SubscriptionOverviewPlanCountDto[];

  @ApiProperty({ type: [SubscriptionOverviewCurrencyAmountDto] })
  normalizedMonthlyByCurrency: SubscriptionOverviewCurrencyAmountDto[];

  @ApiProperty()
  payingOrganizations: number;

  @ApiProperty()
  atRiskOrganizations: number;

  @ApiProperty()
  cancelingAtPeriodEnd: number;
}

const BILLING_EVENT_SEVERITY_VALUES = ['info', 'warning', 'error'] as const;

export class BillingEventListItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  occurredAt: Date;

  @ApiProperty()
  eventType: string;

  @ApiProperty({ nullable: true })
  stripeEventId: string | null;

  @ApiProperty({ nullable: true, description: 'null for a tenant-less event' })
  tenantId: string | null;

  @ApiProperty({ nullable: true })
  workspaceName: string | null;

  @ApiProperty({ description: "The event's tenant was soft-deleted; history outlives the workspace." })
  tenantDeleted: boolean;

  @ApiProperty()
  summary: string;

  @ApiProperty({ enum: BILLING_EVENT_SEVERITY_VALUES })
  severity: (typeof BILLING_EVENT_SEVERITY_VALUES)[number];

  @ApiProperty({ nullable: true })
  amountCents: number | null;

  @ApiProperty({ nullable: true })
  currency: string | null;
}

export class BillingEventListResponseDto {
  @ApiProperty({ type: [BillingEventListItemDto] })
  data: BillingEventListItemDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta: PaginationMetaDto;
}

export class BillingEventTypeCountDto {
  @ApiProperty()
  eventType: string;

  @ApiProperty()
  count: number;
}

export class BillingEventsSummaryDto {
  @ApiProperty()
  failuresLast24h: number;

  @ApiProperty()
  failuresLast7d: number;

  @ApiProperty({ nullable: true })
  lastEventAt: Date | null;

  @ApiProperty()
  totalEvents: number;
}

/** `GET .../events/:id` — the redacted, allow-listed projection. Never the raw Stripe event. */
export class BillingEventDetailDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  occurredAt: Date;

  @ApiProperty()
  eventType: string;

  @ApiProperty({ nullable: true })
  stripeEventId: string | null;

  @ApiProperty({ nullable: true })
  tenantId: string | null;

  @ApiProperty({ nullable: true })
  workspaceName: string | null;

  @ApiProperty()
  tenantDeleted: boolean;

  @ApiProperty()
  summary: string;

  @ApiProperty({ enum: BILLING_EVENT_SEVERITY_VALUES })
  severity: (typeof BILLING_EVENT_SEVERITY_VALUES)[number];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description: 'Redacted, allow-listed projection of the Stripe event. null when unparseable.',
  })
  payload: unknown;

  @ApiProperty()
  payloadUnparseable: boolean;

  @ApiProperty()
  payloadTruncated: boolean;
}
