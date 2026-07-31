import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

import { PaginationDto } from '../../../../common/dto/pagination.dto';
import { IsParsableDateString } from '../../../../common/validators/parsable-date.validator';

/** How many `eventType` values a single request may repeat (STORY-032: "a sane length"). */
const MAX_EVENT_TYPE_FILTERS = 20;

/**
 * Query params for `GET /back-office/billing/events` (STORY-032). Ordering is fixed by
 * the service to `occurred_at desc, id desc` (only the direction is affected by
 * `sortOrder`) — `sortBy` is inherited from `PaginationDto` but unused here.
 */
export class ListEventsDto extends PaginationDto {
  @ApiPropertyOptional({
    description:
      'Filter by Stripe event type (repeatable, e.g. ?eventType=invoice.paid&eventType=invoice.payment_failed). ' +
      'Matched against the indexed event_type column via a parameterized IN — never string-interpolated.',
    type: [String],
    example: ['invoice.payment_failed'],
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @ArrayMaxSize(MAX_EVENT_TYPE_FILTERS)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  eventType?: string[];

  @ApiPropertyOptional({ description: 'Restrict the feed to one tenant' })
  @IsOptional()
  @IsUUID()
  tenantId?: string;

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
    description: 'Only events whose derived severity is error/warning (see BillingEventSeverity)',
    type: Boolean,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }: { value: unknown }) => value === 'true' || value === true)
  onlyFailures?: boolean;

  @ApiPropertyOptional({
    description: "Case-insensitive search across the Stripe event id and the tenant's workspace name",
    example: 'evt_1N',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}
