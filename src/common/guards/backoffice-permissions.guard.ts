import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { BACKOFFICE_PERMISSION_KEY } from '../decorators/require-permission.decorator';
import { hasPermission } from '../../modules/back-office/backoffice-permissions.constants';
import type { BackofficePermission } from '../../modules/back-office/backoffice-permissions.constants';
import type { RequestWithBackofficeUser } from '../../modules/back-office/backoffice-request.interface';

/**
 * BackofficePermissionsGuard (EPIC-06, STORY-028)
 *
 * Reads the `@RequirePermission()` metadata — mirrors how RolesGuard reads 'roles' —
 * and checks it against the static role → permission map
 * (`backoffice-permissions.constants.ts`). Must run after `BackofficeAuthGuard`,
 * which populates `request.backofficeUser`.
 *
 * - No `@RequirePermission()` declared on the handler or class → authentication
 *   alone was the requirement, allow.
 * - `@RequirePermission()` declared but there is no `request.backofficeUser`, or the
 *   staff role's static permission list doesn't include it → deny. Deny-by-default,
 *   same `ForbiddenException('Back-office access required')` message as
 *   `BackofficeAuthGuard`'s forbidden case, so the response never names the missing
 *   permission.
 */
@Injectable()
export class BackofficePermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredPermission = this.reflector.getAllAndOverride<BackofficePermission | undefined>(
      BACKOFFICE_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredPermission) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithBackofficeUser>();
    const staff = request.backofficeUser;

    if (!staff || !hasPermission(staff.role, requiredPermission)) {
      throw new ForbiddenException('Back-office access required');
    }

    return true;
  }
}
