import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

/**
 * DTO for changing the plan on an existing subscription (EPIC-07, STORY-041).
 *
 * Same shape as {@link CreateCheckoutDto} and the same `pro`/`business`
 * restriction, but a deliberately separate type: the two endpoints are not
 * interchangeable. Checkout *creates* a subscription and is only valid when the
 * workspace has none; this one *modifies* the existing subscription's price and
 * is only valid when it has one. Sharing a DTO would invite sharing a handler,
 * which is precisely the conflation that produced the duplicate subscriptions.
 *
 * Downgrading to Free is not a price change at all — it is a cancellation — so
 * it belongs to `POST /billing/cancel`, not here.
 */
export class ChangePlanDto {
  @ApiProperty({ description: 'Plan to move the existing subscription onto', enum: ['pro', 'business'] })
  @IsIn(['pro', 'business'])
  planCode: 'pro' | 'business';

  @ApiProperty({ description: 'Billing interval', enum: ['month', 'year'] })
  @IsIn(['month', 'year'])
  interval: 'month' | 'year';
}
