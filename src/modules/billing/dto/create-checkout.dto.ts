import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

/**
 * DTO for starting a Stripe Checkout session (EPIC-04, STORY-023).
 *
 * Free/Enterprise are deliberately excluded: Free has no Stripe price to check
 * out into, and Enterprise is negotiated out-of-band (limits_override), not
 * self-serve.
 */
export class CreateCheckoutDto {
  @ApiProperty({ description: 'Plan to subscribe to', enum: ['pro', 'business'] })
  @IsIn(['pro', 'business'])
  planCode: 'pro' | 'business';

  @ApiProperty({ description: 'Billing interval', enum: ['month', 'year'] })
  @IsIn(['month', 'year'])
  interval: 'month' | 'year';
}
