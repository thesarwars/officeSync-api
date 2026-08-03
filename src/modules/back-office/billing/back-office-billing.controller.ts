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
import { OrganizationBillingService } from './organization-billing.service';
import { SubscriptionActivityService } from './subscription-activity.service';
import { SubscriptionOverviewService } from './subscription-overview.service';
import { ListActivityDto } from './dto/list-activity.dto';
import { ListEventsDto } from './dto/list-events.dto';
import { ListOrgInvoicesDto, OrganizationDetailQueryDto } from './dto/list-org-invoices.dto';
import { ListSubscriptionsDto } from './dto/list-subscriptions.dto';
import {
  BillingEventDetailDto,
  BillingEventListResponseDto,
  BillingEventTypeCountDto,
  BillingEventsSummaryDto,
  SubscriptionOverviewListResponseDto,
  SubscriptionOverviewSummaryDto,
} from './dto/billing-responses.dto';
import {
  OrganizationActivityListResponseDto,
  OrganizationBillingDetailDto,
  OrganizationInvoiceListResponseDto,
} from './dto/organization-responses.dto';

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
 * subscription overview (STORY-029), the platform billing-event monitor (STORY-032), and
 * the per-organization billing detail + invoice history (STORY-030) + activity timeline (STORY-031).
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
 * STORY-031's `organizations/:tenantId/activity` sits beside STORY-030's two organization routes and
 * carries the same `organizations.read` permission and the same 404 rule — enforced by delegating to
 * `OrganizationBillingService.isOrganizationVisible`, not by a second lookup here.
 *
 * `events/event-types` and `events/summary` are registered before `events/:id` so Nest
 * matches those literal segments first — otherwise `ParseUUIDPipe` would 400 them as an
 * attempted `:id`. The same rule governs STORY-030's `organizations/:tenantId[/invoices]`,
 * which is why they sit **last** in this file: Nest matches in declaration order, so keeping
 * every parameterized route below every literal one means no literal segment this controller
 * gains later (`organizations/summary`, say) can be swallowed as a `tenantId`. Anyone adding
 * such a route must put it above these two; `ParseUUIDPipe` turns the mistake into a loud 400
 * rather than a silently wrong lookup, but the ordering is what keeps it from happening.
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
    private readonly organizationBillingService: OrganizationBillingService,
    private readonly subscriptionActivityService: SubscriptionActivityService,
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

  @Get('organizations/:tenantId')
  @RequirePermission('organizations.read')
  @ApiOperation({
    summary: 'Organization billing detail',
    description:
      "Everything the operator needs about one organization's billing: payer and billing contacts, Stripe " +
      'customer, subscription and effective limits, currency-grouped payment totals, and the card on file. ' +
      'Contains no workspace content — `projectCount` is a count only. The live Stripe card read degrades to ' +
      '`cardUnavailable: true` rather than failing the response.',
  })
  @ApiParam({ name: 'tenantId', description: 'The viewed organization (tenant) id (uuid)' })
  @ApiResponse({ status: 200, description: 'Organization billing detail', type: OrganizationBillingDetailDto })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks organizations.read" })
  @ApiResponse({ status: 404, description: 'No such organization, or it is soft-deleted and includeDeleted is unset' })
  async getOrganization(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query() query: OrganizationDetailQueryDto,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<OrganizationBillingDetailDto> {
    const detail = await this.organizationBillingService.getOrganizationDetail(tenantId, {
      includeDeleted: query.includeDeleted,
    });
    if (!detail) {
      throw new NotFoundException('Organization not found');
    }

    // Audited only now that the read succeeded: a 404 must not leave a row claiming this
    // organization's billing was viewed. This route and the one below are the first in the
    // epic whose audit rows carry a real `tenant_id` — every earlier route is cross-tenant and
    // logs `null` (see BackOfficeAuditEntry). `logRead` swallows its own failures, so a broken
    // audit write cannot turn a successful staff read into a 500.
    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId: detail.organization.id,
      action: 'billing.organization.read',
      entityType: 'tenant',
      entityId: detail.organization.id,
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      context: {
        includeDeleted: query.includeDeleted ?? false,
        deleted: detail.organization.deletedAt !== null,
        subscriptionStatus: detail.subscription.status,
        cardUnavailable: detail.cardUnavailable,
      },
      ip,
      userAgent,
    });

    return detail;
  }

  @Get('organizations/:tenantId/invoices')
  @RequirePermission('organizations.read')
  @ApiOperation({
    summary: 'Organization invoice history',
    description:
      "That organization's invoices, paginated, newest first, optionally filtered by status. Amounts stay in " +
      'their own currency — this route does no summing.',
  })
  @ApiParam({ name: 'tenantId', description: 'The viewed organization (tenant) id (uuid)' })
  @ApiResponse({ status: 200, description: 'Paginated invoice history', type: OrganizationInvoiceListResponseDto })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks organizations.read" })
  @ApiResponse({ status: 404, description: 'No such organization, or it is soft-deleted and includeDeleted is unset' })
  async listOrganizationInvoices(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query() query: ListOrgInvoicesDto,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<OrganizationInvoiceListResponseDto> {
    const result = await this.organizationBillingService.listOrganizationInvoices(tenantId, query);
    if (!result) {
      throw new NotFoundException('Organization not found');
    }

    // Same real-`tenant_id` attribution as the detail route, under its own action so the two
    // reads stay distinguishable in the audit trail.
    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId,
      action: 'billing.organization.invoices.list',
      entityType: 'tenant',
      entityId: tenantId,
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      context: {
        filters: {
          status: query.status ?? null,
          includeDeleted: query.includeDeleted ?? false,
        },
        page: query.page ?? 1,
        limit: query.limit ?? 10,
        total: result.meta.total,
      },
      ip,
      userAgent,
    });

    return result;
  }

  @Get('organizations/:tenantId/activity')
  @RequirePermission('organizations.read')
  @ApiOperation({
    summary: 'Organization subscription activity timeline',
    description:
      "That organization's `billing_history` rows projected into a readable subscription story — started, " +
      'plan changed (both sides), status changed (both sides), renewed, cancellation scheduled/reverted, ' +
      'canceled, invoices paid/failed, card changed. One-for-one with `billing_history`: an event with no ' +
      "narrative is still returned as `kind: 'other'`, so the client decides what to hide. Best-effort by " +
      'design — a malformed payload degrades to `other` rather than failing the page.',
  })
  @ApiParam({ name: 'tenantId', description: 'The viewed organization (tenant) id (uuid)' })
  @ApiResponse({ status: 200, description: 'Paginated activity timeline', type: OrganizationActivityListResponseDto })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: "Token valid but the account's role lacks organizations.read" })
  @ApiResponse({ status: 404, description: 'No such organization, or it is soft-deleted and includeDeleted is unset' })
  async listOrganizationActivity(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query() query: ListActivityDto,
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Req() req: Request,
  ): Promise<OrganizationActivityListResponseDto> {
    const result = await this.subscriptionActivityService.listActivity(tenantId, query);
    if (!result) {
      throw new NotFoundException('Organization not found');
    }

    // Same real-`tenant_id` attribution as the two routes above, under its own action, and
    // written only after the read succeeded — a 404 must not leave a row claiming this
    // organization's activity was viewed.
    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.auditService.logRead({
      actorId: staff.id,
      tenantId,
      action: 'billing.organization.activity.list',
      entityType: 'tenant',
      entityId: tenantId,
      route: `${req.method} ${req.originalUrl.split('?')[0]}`,
      context: {
        filters: {
          kind: query.kind ?? null,
          from: query.from ?? null,
          to: query.to ?? null,
          includeDeleted: query.includeDeleted ?? false,
        },
        page: query.page ?? 1,
        limit: query.limit ?? 10,
        total: result.meta.total,
      },
      ip,
      userAgent,
    });

    return result;
  }
}
