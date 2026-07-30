import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

import { PaginationDto } from '../../../../common/dto/pagination.dto';
import { subscriptionStatusEnum } from '../../../billing/schema/billing.schema';

/**
 * `subscription_status` plus the synthetic `'none'` state for a tenant with no
 * `subscriptions` row (STORY-029). Validated here so an arbitrary string never
 * reaches SQL — `SubscriptionOverviewService` translates `'none'` to
 * `subscriptions.id IS NULL` and every other value to `subscriptions.status = …`.
 */
export const SUBSCRIPTION_OVERVIEW_STATUS_VALUES = [...subscriptionStatusEnum.enumValues, 'none'] as const;

export type SubscriptionOverviewStatus = (typeof SUBSCRIPTION_OVERVIEW_STATUS_VALUES)[number];

/**
 * Query params for `GET /back-office/billing/subscriptions` (and, minus pagination/sort,
 * the `/summary` counterpart — the service builds both from the same filter fields so the
 * list and its summary always agree). See STORY-029.
 */
export class ListSubscriptionsDto extends PaginationDto {
  @ApiPropertyOptional({
    description: "Subscription status, or 'none' for a tenant with no subscriptions row",
    enum: SUBSCRIPTION_OVERVIEW_STATUS_VALUES,
  })
  @IsOptional()
  @IsIn(SUBSCRIPTION_OVERVIEW_STATUS_VALUES)
  status?: SubscriptionOverviewStatus;

  @ApiPropertyOptional({
    description: "Plan code (e.g. 'pro'). 'free' also matches tenants with no subscriptions row.",
    example: 'pro',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  planCode?: string;

  @ApiPropertyOptional({
    description:
      'Case-insensitive search across workspace name, payer email, and Stripe customer/subscription id. ' +
      "'%' and '_' are matched literally.",
    example: 'acme',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({
    description: 'Include soft-deleted tenants',
    type: Boolean,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => value === 'true' || value === true)
  includeDeleted?: boolean = false;
}

/**
 * The subset of `ListSubscriptionsDto` that affects the filtered population — everything
 * except pagination/sort. `GET .../summary` accepts exactly this shape so its counters are
 * always computed over the same population as the list (STORY-029 acceptance criteria).
 */
export type SubscriptionOverviewFilters = Pick<ListSubscriptionsDto, 'status' | 'planCode' | 'q' | 'includeDeleted'>;
