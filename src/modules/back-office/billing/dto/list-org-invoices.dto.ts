import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

import { PaginationDto } from '../../../../common/dto/pagination.dto';
import { invoiceStatusEnum } from '../../../billing/schema/billing.schema';

/** `invoice_status` values, validated here so an arbitrary string never reaches SQL. */
export type InvoiceStatusValue = (typeof invoiceStatusEnum.enumValues)[number];

/**
 * Query params for `GET /back-office/billing/organizations/:tenantId` (STORY-030).
 *
 * `includeDeleted` is the only escape hatch to a soft-deleted organization: without it the
 * route 404s, so an operator has to ask for the deleted record explicitly rather than
 * stumbling into one.
 */
export class OrganizationDetailQueryDto {
  @ApiPropertyOptional({
    description: 'Return the organization even when it is soft-deleted (`deletedAt` is then set)',
    type: Boolean,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => value === 'true' || value === true)
  includeDeleted?: boolean = false;
}

/**
 * Query params for `GET /back-office/billing/organizations/:tenantId/invoices` (STORY-030).
 *
 * Carries its own `includeDeleted` — duplicated from {@link OrganizationDetailQueryDto} rather
 * than inherited, since this DTO already extends `PaginationDto` — so the invoice history of a
 * soft-deleted organization is reachable on exactly the same terms as its detail page. The two
 * routes would otherwise disagree about whether a deleted tenant exists.
 *
 * Ordering is fixed to `created_at, id` (STORY-030: newest first); only the direction responds
 * to `sortOrder`. `sortBy` is inherited from `PaginationDto` and **unused** — same arrangement,
 * and same reason, as `ListEventsDto`. It is documented here because an inherited-but-ignored
 * field still appears in this endpoint's generated Swagger, and a caller who sends
 * `sortBy=amountDue` would otherwise get a 200 whose ordering silently ignored them.
 */
export class ListOrgInvoicesDto extends PaginationDto {
  @ApiPropertyOptional({
    description: 'Only invoices in this status',
    enum: invoiceStatusEnum.enumValues,
  })
  @IsOptional()
  @IsIn(invoiceStatusEnum.enumValues)
  status?: InvoiceStatusValue;

  @ApiPropertyOptional({
    description: 'Allow the invoices of a soft-deleted organization to be listed',
    type: Boolean,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => value === 'true' || value === true)
  includeDeleted?: boolean = false;
}
