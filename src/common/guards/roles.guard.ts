import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { WorkspaceMemberService } from '../../modules/workspace/workspace-member.service';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';

/**
 * RolesGuard
 * Checks if the authenticated user has the required role(s) for the **active
 * workspace**, resolved from `workspace_members` via WorkspaceMemberService —
 * not the legacy `users.role` on the JWT. Works with the @Roles() decorator.
 *
 * Execution order: JwtAuthGuard → TenantGuard → RolesGuard, so `request.tenantId`
 * (the active workspace) is already set for tenant-scoped routes.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly workspaceMemberService: WorkspaceMemberService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>('roles', [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true; // No roles required, allow access
    }

    const request = context
      .switchToHttp()
      .getRequest<{ user?: JwtPayload; tenantId?: string; workspaceRole?: string | null }>();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('User not authenticated');
    }

    // Resolve the effective role from the active workspace, caching on the request so repeat guard
    // evaluations don't re-query. Fall back to the JWT role only when there is no active-workspace
    // context (a @Roles route that also @SkipTenantGuard), preserving the prior behaviour there.
    let effectiveRole = request.workspaceRole;
    if (effectiveRole === undefined) {
      effectiveRole = request.tenantId
        ? await this.workspaceMemberService.getRole(user.id, request.tenantId)
        : user.role;
      request.workspaceRole = effectiveRole;
    }

    const hasRole = requiredRoles.some((role) => effectiveRole === role);

    if (!hasRole) {
      throw new ForbiddenException(`User does not have required role(s): ${requiredRoles.join(', ')}`);
    }

    return true;
  }
}
