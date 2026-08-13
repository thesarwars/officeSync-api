import { Type } from 'class-transformer';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { planIntervalEnum } from '../../../billing/schema/billing.schema';

export const PLAN_INTERVALS = planIntervalEnum.enumValues;
export type PlanInterval = (typeof PLAN_INTERVALS)[number];

/**
 * Plan codes the product itself resolves by name, so they may never be deleted or
 * deactivated through the back office.
 *
 * - `free` is the signup default (`BillingService.createDefaultSubscription`), the
 *   entitlements fallback (`EntitlementsService.getFreeLimits`), and the plan every
 *   downgrade lands on. Losing it would break onboarding outright.
 * - `pro` and `business` are the two self-serve checkout codes (`CreateCheckoutDto`);
 *   deleting one would 400 every upgrade attempt for it.
 * - `enterprise` is what the customer plan chooser renders as the "Contact us" tier.
 *
 * Editing these — price, name, limits — is expected and allowed. Only removal and
 * deactivation are refused, because those are the operations no UI copy can recover from.
 */
export const PROTECTED_PLAN_CODES = ['free', 'pro', 'business', 'enterprise'] as const;

/**
 * The configurable entitlement set, mirroring `PlanLimits` in the billing schema.
 *
 * Every numeric is nullable and `null` means **unlimited**, which is why each one is
 * `@IsOptional()` + explicitly nullable rather than merely absent-able: omitting a field
 * and setting it to null are different intents, and only the second means unlimited.
 * `@Type(() => Number)` is deliberate — these arrive as JSON numbers, but a client that
 * sends `"10"` should be corrected, not rejected with a type error on a nested object.
 */
export class PlanLimitsDto {
  @ApiProperty({ description: 'Seat cap. null = unlimited', nullable: true, example: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxUsers!: number | null;

  @ApiProperty({ description: 'Project cap. null = unlimited', nullable: true, example: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxProjects!: number | null;

  @ApiProperty({ description: 'Task cap. null = unlimited', nullable: true, example: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxTasks!: number | null;

  @ApiProperty({ description: 'Workspace-wide guest cap. null = unlimited', nullable: true, example: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxGuestsTotal!: number | null;

  @ApiProperty({ description: 'Per-project guest cap. null = unlimited', nullable: true, example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxGuestsPerProject!: number | null;

  @ApiProperty({ description: 'Storage cap in bytes. null = unlimited', nullable: true, example: 5368709120 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  storageBytes!: number | null;

  @ApiProperty({ description: 'History retention in days. null = unlimited', nullable: true, example: 90 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  historyDays!: number | null;

  @ApiProperty({ description: 'Gantt view enabled' })
  @IsBoolean()
  ganttEnabled!: boolean;

  @ApiProperty({ description: 'Advanced search enabled' })
  @IsBoolean()
  advancedSearch!: boolean;

  @ApiProperty({ description: 'Follow-up reminders enabled' })
  @IsBoolean()
  followUpReminders!: boolean;

  @ApiProperty({ description: 'Custom email signature enabled' })
  @IsBoolean()
  emailSignature!: boolean;

  @ApiProperty({ description: 'Guest access enabled' })
  @IsBoolean()
  guestsEnabled!: boolean;
}

/**
 * `POST /back-office/plans`.
 *
 * Prices are in **cents**, matching the `plans` columns and Stripe. The Stripe id columns
 * are deliberately absent: they are environment-specific and written by
 * `scripts/setup-stripe-products.ts`, so a plan created here starts unlinked and cannot be
 * checked out until that script runs against the environment.
 */
export class CreatePlanDto {
  @ApiProperty({ description: 'Display name', example: 'Growth' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiProperty({
    description:
      'Stable machine code, lowercase kebab-case. Immutable once created — the product ' +
      'resolves plans by code, so renaming one would silently break checkout and entitlements.',
    example: 'growth',
  })
  @IsString()
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
    message: 'code must be lowercase alphanumeric words separated by single hyphens',
  })
  @MaxLength(50)
  code!: string;

  @ApiProperty({ description: 'Monthly price in cents', example: 1000 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  priceAmount!: number;

  @ApiPropertyOptional({ description: 'Yearly price in cents. null when not sold yearly', example: 10200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  priceAmountYearly?: number | null;

  @ApiPropertyOptional({ description: 'Campaign discount percent (0-100)', example: 15 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  discountPercent?: number | null;

  @ApiPropertyOptional({ description: 'ISO 4217 currency code', default: 'USD', example: 'USD' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a 3-letter uppercase ISO 4217 code' })
  currency?: string;

  @ApiPropertyOptional({ description: 'Billing interval', enum: PLAN_INTERVALS, default: 'month' })
  @IsOptional()
  @IsIn(PLAN_INTERVALS)
  interval?: PlanInterval;

  @ApiPropertyOptional({
    description:
      'The entitlement set. Optional so a tier can be drafted before it is configured — but a ' +
      'plan with no limits resolves to Free everywhere and is hidden from the customer catalog.',
    type: PlanLimitsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlanLimitsDto)
  limits?: PlanLimitsDto | null;

  @ApiPropertyOptional({ description: 'Whether the plan is offered to customers', default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

/**
 * `PATCH /back-office/plans/:id`. Every field optional; `code` is absent by design — see
 * {@link CreatePlanDto.code}.
 */
export class UpdatePlanDto {
  @ApiPropertyOptional({ description: 'Display name', example: 'Growth' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ description: 'Monthly price in cents', example: 1200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  priceAmount?: number;

  @ApiPropertyOptional({ description: 'Yearly price in cents. null when not sold yearly', example: 12240 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  priceAmountYearly?: number | null;

  @ApiPropertyOptional({ description: 'Campaign discount percent (0-100)', example: 15 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  discountPercent?: number | null;

  @ApiPropertyOptional({ description: 'ISO 4217 currency code', example: 'USD' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a 3-letter uppercase ISO 4217 code' })
  currency?: string;

  @ApiPropertyOptional({ description: 'Billing interval', enum: PLAN_INTERVALS })
  @IsOptional()
  @IsIn(PLAN_INTERVALS)
  interval?: PlanInterval;

  @ApiPropertyOptional({ description: 'The entitlement set', type: PlanLimitsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlanLimitsDto)
  limits?: PlanLimitsDto | null;

  @ApiPropertyOptional({ description: 'Whether the plan is offered to customers' })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

/** Query params for `GET /back-office/plans`. */
export class ListPlansDto {
  @ApiPropertyOptional({
    description: 'Include soft-deleted (retired) plans',
    type: Boolean,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => value === 'true' || value === true)
  includeDeleted?: boolean = false;
}

/**
 * One plan as the back office sees it: every column, plus the two derived fields an
 * operator needs before touching a price.
 */
export class BackOfficePlanDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ description: 'Monthly price in cents' }) priceAmount!: number;
  @ApiProperty({ nullable: true }) priceAmountYearly!: number | null;
  @ApiProperty({ nullable: true }) discountPercent!: number | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: PLAN_INTERVALS }) interval!: PlanInterval;
  @ApiProperty({ nullable: true, description: 'Legacy mirror of limits.maxUsers, kept in sync server-side' })
  maxUsers!: number | null;
  @ApiProperty({ type: PlanLimitsDto, nullable: true }) limits!: PlanLimitsDto | null;
  @ApiProperty() active!: boolean;

  @ApiProperty({
    description:
      'Whether this plan has a Stripe product/price attached in this environment. When false, ' +
      'the plan cannot be checked out — `scripts/setup-stripe-products.ts` has not linked it here.',
  })
  stripeLinked!: boolean;

  @ApiProperty({
    description:
      'How many non-deleted subscriptions currently sit on this plan. Non-zero means a price ' +
      'change affects real customers and the plan cannot be retired.',
  })
  subscriberCount!: number;

  @ApiProperty({
    description: 'True for codes the product resolves by name; these cannot be retired or deactivated.',
  })
  protected!: boolean;

  @ApiProperty({ nullable: true }) deletedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}
