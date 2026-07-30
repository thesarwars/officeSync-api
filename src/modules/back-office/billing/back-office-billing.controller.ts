import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { CurrentBackofficeUser, Public, SkipTenantGuard } from '../../../common/decorators';
import { BackofficeAuthGuard } from '../../../common/guards/backoffice-auth.guard';
import { BackofficePermissionsGuard } from '../../../common/guards/backoffice-permissions.guard';
import { BackOfficeAuditService } from '../audit/back-office-audit.service';
import { permissionsForRole } from '../backoffice-permissions.constants';
import type { BackofficePermission } from '../backoffice-permissions.constants';
import type { BackofficeUserContext } from '../backoffice-request.interface';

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
 * Back-office billing reads (EPIC-06). This story only carries the `me` probe route —
 * STORY-029/030 add the actual cross-tenant billing endpoints.
 *
 * `@Public()` + `@SkipTenantGuard()` at class level so the three GLOBAL guards
 * (JwtAuthGuard -> TenantGuard -> GuestScopeGuard) step aside: `@Public()` stops
 * JwtAuthGuard from trying to validate a customer token that isn't there,
 * `@SkipTenantGuard()` stops TenantGuard from demanding (or attaching) an active
 * tenant — exactly the scoping these cross-tenant routes must not inherit.
 * `@UseGuards(...)` is likewise at class level so no future route on this controller
 * can be added unguarded by omission; `BackofficeAuthGuard` then `BackofficePermissionsGuard`
 * do the real authorization work. See ADR-001.
 */
@ApiTags('Back-office')
@ApiBearerAuth()
@Public()
@SkipTenantGuard()
@UseGuards(BackofficeAuthGuard, BackofficePermissionsGuard)
@Controller('back-office/billing')
export class BackOfficeBillingController {
  constructor(private readonly auditService: BackOfficeAuditService) {}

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
}
