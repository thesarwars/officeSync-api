import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

import { PaginationDto } from '../../../../common/dto/pagination.dto';
import { IsParsableDateString } from '../../../../common/validators/parsable-date.validator';
import { ACTIVITY_KINDS } from '../activity-mapper';
import type { ActivityKind } from '../activity-mapper';

/**
 * Query params for `GET /back-office/billing/organizations/:tenantId/activity` (STORY-031).
 *
 * Ordering is fixed to `occurred_at, id` (newest first); only the direction responds to
 * `sortOrder`. `sortBy` is inherited from `PaginationDto` and **unused** — the same
 * arrangement, and the same reason, as `ListEventsDto` and `ListOrgInvoicesDto`: an
 * inherited-but-ignored field still shows up in this endpoint's generated Swagger, and a
 * caller sending `sortBy=amountCents` would otherwise get a 200 that silently ignored them.
 *
 * `includeDeleted` is carried here (rather than inherited) for the same reason
 * `ListOrgInvoicesDto` carries it: the activity tab of a soft-deleted organization must be
 * reachable on exactly the same terms as its detail page and its invoices tab, or the three
 * tabs of one page disagree about whether that organization exists.
 */
export class ListActivityDto extends PaginationDto {
  @ApiPropertyOptional({
    description:
      'Filter by derived activity kind (repeatable, e.g. ?kind=plan.changed&kind=invoice.payment_failed). ' +
      '`kind` is derived from the stored Stripe payload, not stored in a column — see ' +
      'SubscriptionActivityService for what filtering on it costs.',
    enum: ACTIVITY_KINDS,
    isArray: true,
    example: ['invoice.payment_failed'],
  })
  @IsOptional()
  // Same scalar-to-array shape as `ListEventsDto.eventType`: `?kind=renewed` arrives as a
  // string and `?kind=a&kind=b` as an array, and the service only ever handles the array form.
  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @ArrayMaxSize(ACTIVITY_KINDS.length)
  // Validated against the closed set the mapper can actually emit — a filter for a kind that
  // does not exist is a 400, not a silently empty page.
  @IsIn(ACTIVITY_KINDS, { each: true })
  kind?: ActivityKind[];

  @ApiPropertyOptional({ description: 'occurred_at range start (ISO 8601, inclusive)' })
  @IsOptional()
  @IsParsableDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'occurred_at range end (ISO 8601, inclusive). A date-only value covers that whole day.',
  })
  @IsOptional()
  @IsParsableDateString()
  to?: string;

  @ApiPropertyOptional({
    description: 'Allow the activity of a soft-deleted organization to be listed',
    type: Boolean,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => value === 'true' || value === true)
  includeDeleted?: boolean = false;
}
