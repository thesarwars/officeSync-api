import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { CurrentBackofficeUser, Public, RequirePermission, SkipTenantGuard } from '../../../common/decorators';
import { BackofficeAuthGuard } from '../../../common/guards/backoffice-auth.guard';
import { BackofficePermissionsGuard } from '../../../common/guards/backoffice-permissions.guard';
import { BackOfficeAuditService } from '../audit/back-office-audit.service';
import { permissionsForRole } from '../backoffice-permissions.constants';
import type { BackofficePermission } from '../backoffice-permissions.constants';
import type { BackofficeUserContext } from '../backoffice-request.interface';
import { BillingEventsService } from './billing-events.service';
import { SubscriptionOverviewService } from './subscription-overview.service';
import { ListEventsDto } from './dto/list-events.dto';
import { ListSubscriptionsDto } from './dto/list-subscriptions.dto';
import {
  BillingEventDetailDto,
  BillingEventListResponseDto,
  BillingEventTypeCountDto,
  BillingEventsSummaryDto,
  SubscriptionOverviewListResponseDto,
  SubscriptionOverviewSummaryDto,
} from './dto/billing-responses.dto';

/**
 * The `GET /back-office/billing/me` response shape (EPIC-06, STORY-028's probe route).
 * `permissions` is resolved from the static role map, never stored per-user.
 */
interface BackofficeMeResponse {
  id: string;
  email: string;
  fullName: string;
  role: BackofficeUserContext['role'];
  permissions: readonly BackofficePermission[];
}

/**
 * Back-office billing reads (EPIC-06): the `me` probe (STORY-028), the cross-tenant
 * subscription overview (STORY-029), and the platform billing-event monitor (STORY-032).
 * STORY-030's per-organization routes are a separate, not-yet-landed addition.
 *
 * `@Public()` + `@SkipTenantGuard()` at class level so the three GLOBAL guards
 * (JwtAuthGuard -> TenantGuard -> GuestScopeGuard) step aside: `@Public()` stops
 * JwtAuthGuard from trying to validate a customer token that isn't there,
 * `@SkipTenantGuard()` stops TenantGuard from demanding (or attaching) an active
 * tenant — exactly the scoping these cross-tenant routes must not inherit.
 * `@UseGuards(...)` is likewise at class level so no future route on this controller
 * can be added unguarded by omission; `BackofficeAuthGuard` then `BackofficePermissionsGuard`
 * do the real authorization work. See ADR-001.
 *
 * Every route below carries an explicit `@RequirePermission(...)` even where every current
 * role happens to hold it: `BackofficePermissionsGuard` treats a missing decorator as
 * "authenticated is enough", so omitting it here would be a silent, easy-to-miss widening
 * the moment a narrower role is introduced — and on `events/:id` it would actively defeat
 * the `events.payload.read` split a `read_only` account is meant to be denied.
 *
 * `events/event-types` and `events/summary` are registered before `events/:id` so Nest
 * matches those literal segments first — otherwise `ParseUUIDPipe` would 400 them as an
 * attempted `:id`.
 */
@ApiTags('Back-office')
@ApiBearerAuth()
@Public()
@SkipTenantGuard()
@UseGuards(BackofficeAuthGuard, BackofficePermissionsGuard)
@Controller('back-office/billing')
export class BackOfficeBillingController {
  constructor(
    private readonly auditService: BackOfficeAuditService,
    private readonly subscriptionOverviewService: SubscriptionOverviewService,
    private readonly billingEventsService: BillingEventsService,
  ) {}

  @Get('me')
  @ApiOperation({
    summary: 'Current staff identity',
    description:
      'The authenticated back-office staff member and their resolved permissions. ' +
      'Authentication alone is the requirement — no @RequirePermission().',
  })
  @ApiResponse({ status: 200, description: 'Resolved staff identity + permissions' })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: 'Token valid but the account is inactive or gone' })
  async getMe(
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<BackofficeMeResponse> {
    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId: null,
      action: 'billing.me.read',
      // Method + path with the query string stripped. Bare `req.originalUrl` would persist
      // raw query strings into the audit trail, which backoffice-audit-logs.md forbids.
      // (`req.route` would give the `:param` pattern but is untyped in Express's types.)
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      ip,
      userAgent,
    });

    return {
      id: staff.id,
      email: staff.email,
      fullName: staff.fullName,
      role: staff.role,
      permissions: permissionsForRole(staff.role),
    };
  }

  @Get('subscriptions')
  @RequirePermission('billing.read')
  @ApiOperation({
    summary: 'Cross-tenant subscription overview',
    description:
      'Every non-deleted tenant (paginated), with its billing state — including Free/no-subscription ' +
      'workspaces, which are driven from `tenants` rather than `subscriptions` so they are never hidden.',
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated subscription overview',
    type: SubscriptionOverviewListResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks billing.read" })
  async listSubscriptions(
    @Query() query: ListSubscriptionsDto,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<SubscriptionOverviewListResponseDto> {
    const result = await this.subscriptionOverviewService.listSubscriptions(query);

    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId: null,
      action: 'billing.subscriptions.list',
      entityType: 'tenant',
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      context: {
        filters: {
          status: query.status ?? null,
          planCode: query.planCode ?? null,
          q: query.q ?? null,
          includeDeleted: query.includeDeleted ?? false,
        },
        page: query.page ?? 1,
        limit: query.limit ?? 10,
        sortBy: query.sortBy ?? null,
        sortOrder: query.sortOrder ?? null,
        total: result.meta.total,
      },
      ip,
      userAgent,
    });

    return result;
  }

  @Get('subscriptions/summary')
  @RequirePermission('billing.read')
  @ApiOperation({
    summary: 'Subscription overview counters',
    description:
      'Platform-wide counters over the same filtered population as `GET subscriptions`: status/plan ' +
      'breakdowns and per-currency normalized monthly totals — money is never summed across currencies.',
  })
  @ApiResponse({ status: 200, description: 'Subscription overview summary', type: SubscriptionOverviewSummaryDto })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks billing.read" })
  async getSubscriptionsSummary(
    @Query() query: ListSubscriptionsDto,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<SubscriptionOverviewSummaryDto> {
    const summary = await this.subscriptionOverviewService.getSummary(query);

    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId: null,
      action: 'billing.subscriptions.summary',
      entityType: 'tenant',
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      context: {
        filters: {
          status: query.status ?? null,
          planCode: query.planCode ?? null,
          q: query.q ?? null,
          includeDeleted: query.includeDeleted ?? false,
        },
        totalOrganizations: summary.totalOrganizations,
      },
      ip,
      userAgent,
    });

    return summary;
  }

  @Get('events')
  @RequirePermission('events.read')
  @ApiOperation({
    summary: 'Platform billing-event feed',
    description:
      'Every Stripe event recorded in `billing_history`, cross-tenant, newest first. Events belonging ' +
      'to a soft-deleted tenant still appear, marked `tenantDeleted: true`.',
  })
  @ApiResponse({ status: 200, description: 'Paginated billing-event feed', type: BillingEventListResponseDto })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks events.read" })
  async listEvents(
    @Query() query: ListEventsDto,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<BillingEventListResponseDto> {
    const result = await this.billingEventsService.listEvents(query);

    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId: null,
      action: 'billing.events.list',
      entityType: 'billing_history',
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      context: {
        filters: {
          eventType: query.eventType ?? null,
          tenantId: query.tenantId ?? null,
          from: query.from ?? null,
          to: query.to ?? null,
          onlyFailures: query.onlyFailures ?? false,
          q: query.q ?? null,
        },
        page: query.page ?? 1,
        limit: query.limit ?? 10,
        sortOrder: query.sortOrder ?? null,
        total: result.meta.total,
      },
      ip,
      userAgent,
    });

    return result;
  }

  @Get('events/event-types')
  @RequirePermission('events.read')
  @ApiOperation({
    summary: 'Distinct billing event types',
    description: 'Distinct `event_type` values present in `billing_history`, with counts, for the filter dropdown.',
  })
  @ApiResponse({ status: 200, description: 'Event types with counts', type: [BillingEventTypeCountDto] })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks events.read" })
  async getEventTypes(
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<BillingEventTypeCountDto[]> {
    const eventTypes = await this.billingEventsService.getEventTypes();

    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId: null,
      action: 'billing.events.eventTypes.list',
      entityType: 'billing_history',
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      context: { resultCount: eventTypes.length },
      ip,
      userAgent,
    });

    return eventTypes;
  }

  @Get('events/summary')
  @RequirePermission('events.read')
  @ApiOperation({
    summary: 'Billing-event health counters',
    description:
      'Failure counters and platform totals for the monitor’s health strip: 24h/7d failure counts, ' +
      'the last event time, and the total event count.',
  })
  @ApiResponse({ status: 200, description: 'Billing-event summary counters', type: BillingEventsSummaryDto })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks events.read" })
  async getEventsSummary(
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<BillingEventsSummaryDto> {
    const summary = await this.billingEventsService.getSummary();

    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId: null,
      action: 'billing.events.summary',
      entityType: 'billing_history',
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      context: { totalEvents: summary.totalEvents },
      ip,
      userAgent,
    });

    return summary;
  }

  @Get('events/:id')
  @RequirePermission('events.payload.read')
  @ApiOperation({
    summary: 'Billing-event detail (redacted payload)',
    description:
      'One `billing_history` row with a redacted, allow-listed projection of its Stripe payload — never ' +
      'the raw event. Requires `events.payload.read`; `read_only` staff can see the feed but not this route.',
  })
  @ApiParam({ name: 'id', description: 'billing_history row id (uuid)' })
  @ApiResponse({ status: 200, description: 'Billing-event detail', type: BillingEventDetailDto })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks events.payload.read" })
  @ApiResponse({ status: 404, description: 'No billing_history row with this id' })
  async getEvent(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<BillingEventDetailDto> {
    const event = await this.billingEventsService.getEventById(id);
    if (!event) {
      throw new NotFoundException('Billing event not found');
    }

    // Attributable to one customer (when the event's tenant is known) — unlike the list/summary
    // routes above, which are cross-tenant and always log `tenantId: null`.
    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId: event.tenantId,
      action: 'billing.events.read',
      entityType: 'billing_history',
      entityId: event.id,
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      context: { eventType: event.eventType },
      ip,
      userAgent,
    });

    return event;
  }
}
