import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { GuestAccessService } from '../../modules/guest/guest-access.service';
import { GuestScopeResolver } from '../../modules/guest/guest-scope-resolver.service';
import { GUEST_READABLE_KEY, type GuestReadableDescriptor } from '../decorators';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';

/**
 * GuestScopeGuard (EPIC-02, STORY-015)
 *
 * Deny-by-default, server-side enforcement that a `guest`-role user can only
 * READ, and only within their `guest_project_access` project set for the active
 * workspace. A no-op for every non-guest role.
 *
 * Runs as the third global guard (after JwtAuthGuard → TenantGuard), so
 * `request.workspaceRole` (the live per-workspace role) and `request.tenantId`
 * are already set. The role comes from that live lookup, never the JWT claim.
 *
 * Contract for guests:
 * - A handler NOT marked `@GuestReadable` → ForbiddenException. This covers all
 *   writes, every non-guest module, and any future untagged endpoint.
 * - A marked handler additionally has its target project/task/file resolved and
 *   checked against the guest's set → NotFoundException if outside it (404, so a
 *   guest cannot probe which projects exist).
 * - List handlers attach the guest's allowed project ids to the request; the
 *   service filters (and treats the guest as scoped to nothing if the array is
 *   empty), so the list path fails safe rather than open.
 */
@Injectable()
export class GuestScopeGuard implements CanActivate {
  private readonly logger = new Logger(GuestScopeGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly guestAccess: GuestAccessService,
    private readonly resolver: GuestScopeResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const targetClass = context.getClass();

    // Public / tenant-skipped routes carry no guest context (JwtAuthGuard/TenantGuard
    // did not run or did not resolve a workspace role) — nothing to enforce here.
    if (this.reflector.getAllAndOverride<boolean>('isPublic', [handler, targetClass])) return true;
    if (this.reflector.getAllAndOverride<boolean>('skipTenantGuard', [handler, targetClass])) return true;

    const request = context.switchToHttp().getRequest<{
      user?: JwtPayload;
      tenantId?: string;
      workspaceRole?: string | null;
      params?: Record<string, string>;
      guestProjectIds?: string[];
    }>();

    // Only guests are constrained; every other role passes untouched.
    if (request.workspaceRole !== 'guest') return true;

    const user = request.user;
    const tenantId = request.tenantId;
    if (!user || !tenantId) {
      throw new ForbiddenException('Guest access requires an active workspace context');
    }

    const descriptor = this.reflector.getAllAndOverride<GuestReadableDescriptor>(GUEST_READABLE_KEY, [
      handler,
      targetClass,
    ]);

    // Deny-by-default: anything a guest is not explicitly allowed to read.
    if (!descriptor) {
      this.logger.warn(`Guest ${user.id} denied at ${targetClass.name}.${handler.name} (not guest-readable)`);
      throw new ForbiddenException('Guests do not have access to this resource');
    }

    const allowedProjectIds = await this.guestAccess.listProjectIds(user.id, tenantId);
    // Attach for list/self handlers so services filter (empty array = see nothing → fail safe).
    request.guestProjectIds = allowedProjectIds;

    const param = descriptor.param ?? 'id';
    const paramValue = request.params?.[param];

    switch (descriptor.scope) {
      case 'projectList':
      case 'taskList':
      case 'self':
        // Cross-project or session-scoped: authorized here, filtered by the service.
        return true;

      case 'project':
        return this.assertProject(allowedProjectIds, paramValue);

      case 'task': {
        const projectId = paramValue ? await this.resolver.projectIdForTask(paramValue, tenantId) : null;
        return this.assertProject(allowedProjectIds, projectId);
      }

      case 'file': {
        const projectId = paramValue ? await this.resolver.projectIdForFile(paramValue, tenantId) : null;
        return this.assertProject(allowedProjectIds, projectId);
      }

      default:
        // An unknown scope is a programming error — fail closed.
        throw new ForbiddenException('Guests do not have access to this resource');
    }
  }

  /** Allow only when the resolved project is in the guest's set; otherwise 404 (no existence leak). */
  private assertProject(allowedProjectIds: string[], projectId: string | null | undefined): boolean {
    if (!projectId || !allowedProjectIds.includes(projectId)) {
      throw new NotFoundException('Resource not found');
    }
    return true;
  }
}
