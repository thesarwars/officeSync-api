import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { CurrentBackofficeUser, Public, RequirePermission, SkipTenantGuard } from '../../../common/decorators';
import { BackofficeAuthGuard } from '../../../common/guards/backoffice-auth.guard';
import { BackofficePermissionsGuard } from '../../../common/guards/backoffice-permissions.guard';
import { BackOfficeAuditService } from '../audit/back-office-audit.service';
import type { BackofficeUserContext } from '../backoffice-request.interface';
import { BackOfficePlansService } from './back-office-plans.service';
import { BackOfficePlanDto, CreatePlanDto, ListPlansDto, UpdatePlanDto } from './dto/plan.dto';

/**
 * Plan catalog management for back-office staff.
 *
 * The guard stack, the `@Public()` + `@SkipTenantGuard()` pair, and the reason every route
 * carries an explicit `@RequirePermission(...)` are all the same as
 * `BackOfficeBillingController` — see the class comment there.
 *
 * What is different: these are the back office's first **writes**. Two consequences the
 * routes below encode:
 *
 * - Reading the catalog needs `billing.read` (every role has it). Changing it needs
 *   `plans.manage`, which only `finance` and `super_admin` hold. Pricing is a commercial
 *   decision, and the roles that need to *see* billing are not the roles that should set it.
 * - Every mutation is audited through `logWrite` with the before/after state in `context`,
 *   and audited **after** the write succeeds — a rejected edit must not leave a row
 *   claiming the catalog changed. Reads are audited the same way the billing controller
 *   audits its own.
 *
 * A price edited here changes what the catalog *displays*, not what Stripe *charges*; see
 * `BackOfficePlansService` and the `stripeLinked` field.
 */
@ApiTags('Back-office')
@ApiBearerAuth()
@Public()
@SkipTenantGuard()
@UseGuards(BackofficeAuthGuard, BackofficePermissionsGuard)
@Controller('back-office/plans')
export class BackOfficePlansController {
  constructor(
    private readonly auditService: BackOfficeAuditService,
    private readonly plansService: BackOfficePlansService,
  ) {}

  @Get()
  @RequirePermission('billing.read')
  @ApiOperation({
    summary: 'Plan catalog (staff view)',
    description:
      'Every plan, including inactive ones the customer catalog hides, each with its live ' +
      'subscriber count, whether Stripe is linked in this environment, and whether the code is ' +
      'protected from retirement.',
  })
  @ApiResponse({ status: 200, description: 'Plans, cheapest tier first', type: [BackOfficePlanDto] })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks billing.read" })
  async listPlans(
    @Query() query: ListPlansDto,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<BackOfficePlanDto[]> {
    const result = await this.plansService.list(query.includeDeleted);

    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId: null,
      action: 'plans.list',
      entityType: 'plan',
      route: this.routeOf(req),
      context: { includeDeleted: query.includeDeleted ?? false, resultCount: result.length },
      ip,
      userAgent,
    });

    return result;
  }

  @Post()
  @RequirePermission('plans.manage')
  @ApiOperation({
    summary: 'Create a plan',
    description:
      'Adds a tier to the catalog. It starts with no Stripe product/price, so it cannot be ' +
      'checked out until `scripts/setup-stripe-products.ts` links it in this environment — ' +
      'the response reports that as `stripeLinked: false`. A plan created without `limits` ' +
      'resolves to Free limits and is hidden from the customer-facing catalog.',
  })
  @ApiResponse({ status: 201, description: 'Plan created', type: BackOfficePlanDto })
  @ApiResponse({ status: 400, description: 'Invalid body (bad code format, negative price, malformed limits)' })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks plans.manage" })
  @ApiResponse({ status: 409, description: 'A plan already uses that code (possibly a retired one)' })
  async createPlan(
    @Body() dto: CreatePlanDto,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<BackOfficePlanDto> {
    const created = await this.plansService.create(dto);

    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logWrite({
      actorId: staff.id,
      tenantId: null,
      action: 'plans.create',
      entityType: 'plan',
      entityId: created.id,
      route: this.routeOf(req),
      context: {
        code: created.code,
        name: created.name,
        priceAmount: created.priceAmount,
        priceAmountYearly: created.priceAmountYearly,
        currency: created.currency,
        interval: created.interval,
        active: created.active,
        limits: created.limits,
      },
      ip,
      userAgent,
    });

    return created;
  }

  @Patch(':id')
  @RequirePermission('plans.manage')
  @ApiOperation({
    summary: 'Edit a plan',
    description:
      'Partial update. `code` is not editable — the product resolves plans by code, so renaming ' +
      'one would break checkout and entitlements silently. Editing `limits` changes the ' +
      'entitlements of every workspace already on the plan, immediately and without a redeploy. ' +
      'Editing a price does **not** change what Stripe charges.',
  })
  @ApiParam({ name: 'id', description: 'Plan id (uuid)' })
  @ApiResponse({ status: 200, description: 'Plan updated', type: BackOfficePlanDto })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks plans.manage" })
  @ApiResponse({ status: 404, description: 'No such plan, or it is retired' })
  @ApiResponse({ status: 409, description: 'Attempt to deactivate a protected plan code' })
  async updatePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlanDto,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<BackOfficePlanDto> {
    // Captured before the write so the audit row records what actually changed rather than
    // just the end state — "Pro went to $15" is the fact worth keeping, not "Pro is $15".
    const before = await this.plansService.findById(id);
    if (!before) {
      throw new NotFoundException('Plan not found');
    }

    const updated = await this.plansService.update(id, dto);

    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logWrite({
      actorId: staff.id,
      tenantId: null,
      action: 'plans.update',
      entityType: 'plan',
      entityId: updated.id,
      route: this.routeOf(req),
      context: {
        code: updated.code,
        subscriberCount: updated.subscriberCount,
        stripeLinked: updated.stripeLinked,
        changed: this.diff(before, updated),
      },
      ip,
      userAgent,
    });

    return updated;
  }

  @Delete(':id')
  @RequirePermission('plans.manage')
  @ApiOperation({
    summary: 'Retire a plan',
    description:
      'Soft-deletes and deactivates the plan. Refused for the codes the product resolves by ' +
      'name (free, pro, business, enterprise) and for any plan that still has subscriptions — ' +
      'move those to another plan first.',
  })
  @ApiParam({ name: 'id', description: 'Plan id (uuid)' })
  @ApiResponse({ status: 200, description: 'Plan retired', type: BackOfficePlanDto })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks plans.manage" })
  @ApiResponse({ status: 404, description: 'No such plan, or it is already retired' })
  @ApiResponse({ status: 409, description: 'Protected plan code, or the plan still has subscriptions' })
  async removePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<BackOfficePlanDto> {
    const removed = await this.plansService.remove(id);

    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logWrite({
      actorId: staff.id,
      tenantId: null,
      action: 'plans.retire',
      entityType: 'plan',
      entityId: removed.id,
      route: this.routeOf(req),
      context: { code: removed.code, name: removed.name },
      ip,
      userAgent,
    });

    return removed;
  }

  /** Method + path with the query string stripped — `backoffice-audit-logs.md` forbids storing raw query strings. */
  private routeOf(req: Request): string {
    return `${req.method} ${req.originalUrl.split('?')[0]}`;
  }

  /**
   * The fields that actually changed, as `{ field: { from, to } }`.
   *
   * Only the operator-editable columns are compared — `updatedAt` always differs and
   * `subscriberCount`/`stripeLinked` are derived, so including any of them would make every
   * audit row look like a change to them.
   */
  private diff(before: BackOfficePlanDto, after: BackOfficePlanDto): Record<string, { from: unknown; to: unknown }> {
    const fields = [
      'name',
      'priceAmount',
      'priceAmountYearly',
      'discountPercent',
      'currency',
      'interval',
      'maxUsers',
      'limits',
      'active',
    ] as const;

    const changed: Record<string, { from: unknown; to: unknown }> = {};
    for (const field of fields) {
      // JSON comparison so `limits` is compared by value; every other field here is a
      // primitive, for which it degenerates to normal equality.
      if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) {
        changed[field] = { from: before[field], to: after[field] };
      }
    }
    return changed;
  }
}
