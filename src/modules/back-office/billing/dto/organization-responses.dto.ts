import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';

import type { PlanLimits } from '../../../billing/schema/billing.schema';
import { invoiceStatusEnum, planIntervalEnum } from '../../../billing/schema/billing.schema';
import { tenantStatusEnum } from '../../../tenant/schema/tenant.schema';
import { ACTIVITY_KINDS } from '../activity-mapper';
import { PaginationMetaDto } from './billing-responses.dto';
import { SUBSCRIPTION_OVERVIEW_STATUS_VALUES } from './list-subscriptions.dto';

/**
 * Swagger response classes for STORY-030's per-organization billing routes.
 *
 * A separate file from `billing-responses.dto.ts` — which already carries STORY-029's and
 * STORY-032's classes — because this story alone contributes ten nested shapes; folding them in
 * would turn that file into a 500-line grab bag with no seam between stories. `PaginationMetaDto`
 * is imported from there rather than redeclared: one pagination envelope, one definition.
 *
 * As with the existing classes, `OrganizationBillingService` returns plain interfaces and
 * `TransformInterceptor` never runs `class-transformer` over the payload, so a structurally
 * compatible object satisfies these at the type level. They exist so `@ApiResponse({ type })`
 * has something concrete for the generated client (`client/` reads `/docs`).
 */

/** The payer and each billing contact share this shape. */
export class OrganizationPersonDto {
  @ApiProperty()
  userId: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty()
  email: string;

  @ApiProperty({ nullable: true })
  avatarUrl: string | null;

  @ApiProperty({ nullable: true })
  lastSeenAt: Date | null;

  @ApiProperty({ description: 'Microsoft-authenticated account (`ms_user_id` is set)' })
  isMicrosoftAccount: boolean;
}

export class OrganizationSummaryDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true })
  companyType: string | null;

  @ApiProperty({ nullable: true })
  teamSize: string | null;

  @ApiProperty({ enum: tenantStatusEnum.enumValues })
  status: (typeof tenantStatusEnum.enumValues)[number];

  @ApiProperty()
  onboarded: boolean;

  @ApiProperty({ nullable: true })
  onboardedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ nullable: true, description: 'Set only when the organization is soft-deleted' })
  deletedAt: Date | null;

  @ApiProperty({ description: "Active non-guest members — the same definition as the subscriptions list's" })
  memberCount: number;

  @ApiProperty()
  guestCount: number;

  @ApiProperty({ description: 'A count only — this response never carries project names' })
  projectCount: number;
}

export class OrganizationCustomerDto {
  @ApiProperty({ nullable: true })
  stripeCustomerId: string | null;

  @ApiProperty({ nullable: true })
  stripeSubscriptionId: string | null;

  @ApiProperty({ nullable: true, description: 'Dashboard deep link; null when there is no customer' })
  stripeDashboardUrl: string | null;
}

export class OrganizationSubscriptionDto {
  @ApiProperty()
  planCode: string;

  @ApiProperty()
  planName: string;

  @ApiProperty({ enum: SUBSCRIPTION_OVERVIEW_STATUS_VALUES, description: "'none' when there is no subscriptions row" })
  status: (typeof SUBSCRIPTION_OVERVIEW_STATUS_VALUES)[number];

  @ApiProperty({ enum: planIntervalEnum.enumValues, nullable: true })
  interval: (typeof planIntervalEnum.enumValues)[number] | null;

  @ApiProperty({ nullable: true })
  currentPeriodStart: Date | null;

  @ApiProperty({ nullable: true })
  currentPeriodEnd: Date | null;

  @ApiProperty({ nullable: true })
  trialEnd: Date | null;

  @ApiProperty()
  cancelAtPeriodEnd: boolean;

  @ApiProperty({ description: 'The subscription carries a negotiated `limits_override`' })
  hasLimitsOverride: boolean;

  // Left as a free-form object on purpose: `PlanLimits` is EPIC-03's contract, and a
  // hand-copied Swagger mirror of it here would be a second declaration of someone else's
  // shape, free to drift the moment a limit is added.
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Effective limits from EntitlementsService (`PlanLimits`): override over plan over Free',
  })
  effectiveLimits: PlanLimits;
}

/** Money for one currency — never summed across currencies (EPIC-06). */
export class OrganizationPaymentsByCurrencyDto {
  @ApiProperty()
  currency: string;

  @ApiProperty({ description: 'sum(amount_paid) in this currency' })
  lifetimeCollectedCents: number;

  @ApiProperty({ description: 'sum(amount_due - amount_paid) over open/uncollectible, clamped at 0' })
  outstandingCents: number;

  @ApiProperty()
  invoiceCount: number;

  @ApiProperty()
  paidCount: number;

  @ApiProperty()
  openCount: number;

  @ApiProperty({ description: 'Invoices Stripe gave up collecting (`uncollectible`)' })
  failedCount: number;

  @ApiProperty()
  voidCount: number;
}

export class OrganizationPaymentsDto {
  @ApiProperty({ type: [OrganizationPaymentsByCurrencyDto], description: 'Empty for an organization with no invoices' })
  byCurrency: OrganizationPaymentsByCurrencyDto[];

  @ApiProperty({ nullable: true })
  lastPaymentAt: Date | null;

  @ApiProperty({ enum: invoiceStatusEnum.enumValues, nullable: true })
  lastInvoiceStatus: (typeof invoiceStatusEnum.enumValues)[number] | null;

  @ApiProperty({ nullable: true, description: 'null when the subscription is canceled or set to cancel' })
  nextRenewalAt: Date | null;

  @ApiProperty()
  hasEverPaid: boolean;
}

/** Read live from Stripe on every request — never stored. */
export class OrganizationCardDto {
  @ApiProperty()
  brand: string;

  @ApiProperty()
  last4: string;

  @ApiProperty()
  expMonth: number;

  @ApiProperty()
  expYear: number;
}

/** `GET /back-office/billing/organizations/:tenantId` (STORY-030). */
export class OrganizationBillingDetailDto {
  @ApiProperty({ type: OrganizationSummaryDto })
  organization: OrganizationSummaryDto;

  @ApiProperty({ type: OrganizationPersonDto, nullable: true, description: 'The workspace owner' })
  payer: OrganizationPersonDto | null;

  @ApiProperty({ description: 'The workspace has no owner membership — the page still renders' })
  payerMissing: boolean;

  @ApiProperty({ type: [OrganizationPersonDto], description: 'Workspace admins, capped at 10' })
  billingContacts: OrganizationPersonDto[];

  @ApiProperty({ type: OrganizationCustomerDto })
  customer: OrganizationCustomerDto;

  @ApiProperty({ type: OrganizationSubscriptionDto })
  subscription: OrganizationSubscriptionDto;

  @ApiProperty({ type: OrganizationPaymentsDto })
  payments: OrganizationPaymentsDto;

  @ApiProperty({ type: OrganizationCardDto, nullable: true })
  card: OrganizationCardDto | null;

  @ApiProperty({ description: 'The live Stripe read could not be performed (no key, error, or timeout)' })
  cardUnavailable: boolean;
}

export class OrganizationInvoiceDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  amountDue: number;

  @ApiProperty()
  amountPaid: number;

  @ApiProperty()
  currency: string;

  @ApiProperty({ enum: invoiceStatusEnum.enumValues })
  status: (typeof invoiceStatusEnum.enumValues)[number];

  @ApiProperty({ nullable: true })
  billingReason: string | null;

  @ApiProperty({ nullable: true })
  hostedInvoiceUrl: string | null;

  @ApiProperty({ nullable: true })
  invoicePdfUrl: string | null;

  @ApiProperty({ nullable: true })
  paidAt: Date | null;

  @ApiProperty()
  createdAt: Date;
}

export class OrganizationInvoiceListResponseDto {
  @ApiProperty({ type: [OrganizationInvoiceDto] })
  data: OrganizationInvoiceDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta: PaginationMetaDto;
}

/**
 * One side of a `plan.changed` transition (STORY-031). Every field but `stripePriceId` is
 * `null` when the price id maps to no local plan — the raw id is then the only fact known.
 */
export class OrganizationActivityPlanRefDto {
  @ApiProperty({ nullable: true, description: 'null when the Stripe price id maps to no local plan' })
  planCode: string | null;

  @ApiProperty({ nullable: true })
  planName: string | null;

  @ApiProperty({
    enum: planIntervalEnum.enumValues,
    nullable: true,
    description: 'Derived from which price id matched (monthly vs yearly), not from plans.interval',
  })
  interval: (typeof planIntervalEnum.enumValues)[number] | null;

  @ApiProperty({ nullable: true })
  stripePriceId: string | null;
}

/**
 * One line of `GET /back-office/billing/organizations/:tenantId/activity` (STORY-031).
 *
 * A best-effort projection of a stored Stripe event, not a financial ledger: anything the
 * payload does not support degrades to `kind: 'other'` with the raw `eventType` as its title.
 */
@ApiExtraModels(OrganizationActivityPlanRefDto)
export class OrganizationActivityItemDto {
  @ApiProperty({ description: 'The source billing_history row id' })
  id: string;

  @ApiProperty()
  occurredAt: Date;

  @ApiProperty({ enum: ACTIVITY_KINDS, description: 'Derived from the payload on every read — never stored' })
  kind: (typeof ACTIVITY_KINDS)[number];

  @ApiProperty()
  title: string;

  @ApiProperty({ nullable: true })
  detail: string | null;

  @ApiProperty({
    nullable: true,
    description:
      'The before side: a plan reference on `plan.changed`, a raw Stripe status string on ' +
      '`status.changed`, null otherwise',
    oneOf: [{ type: 'string' }, { $ref: getSchemaPath(OrganizationActivityPlanRefDto) }],
  })
  from: string | OrganizationActivityPlanRefDto | null;

  @ApiProperty({
    nullable: true,
    description: 'The after side, in the same shapes as `from`',
    oneOf: [{ type: 'string' }, { $ref: getSchemaPath(OrganizationActivityPlanRefDto) }],
  })
  to: string | OrganizationActivityPlanRefDto | null;

  @ApiProperty({ nullable: true, description: 'Invoice events only, in minor units' })
  amountCents: number | null;

  @ApiProperty({ nullable: true })
  currency: string | null;

  @ApiProperty({ description: 'The raw Stripe event type this line was derived from' })
  eventType: string;

  @ApiProperty({ nullable: true })
  stripeEventId: string | null;

  @ApiProperty({ nullable: true, description: "The invoice's hosted URL, when the source event carries one" })
  invoiceUrl: string | null;
}

/**
 * `PaginationMetaDto` plus `truncated` (STORY-031). `kind` is derived from the payload rather
 * than stored, so a filtered read can only see a bounded window of history — this is how the
 * response says that `total` is a lower bound and `hasNextPage: false` describes the window
 * rather than the whole timeline.
 */
export class OrganizationActivityMetaDto extends PaginationMetaDto {
  @ApiProperty({
    description:
      'The kind filter reached the row-scan ceiling, so older history was not examined. ' +
      '`total` is a lower bound. Always false on an unfiltered read.',
  })
  truncated: boolean;
}

export class OrganizationActivityListResponseDto {
  @ApiProperty({ type: [OrganizationActivityItemDto] })
  data: OrganizationActivityItemDto[];

  @ApiProperty({ type: OrganizationActivityMetaDto })
  meta: OrganizationActivityMetaDto;
}
