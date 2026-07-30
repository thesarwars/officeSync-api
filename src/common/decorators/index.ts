import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import type {
  BackofficeUserContext,
  RequestWithBackofficeUser,
} from '../../modules/back-office/backoffice-request.interface';

/**
 * CurrentUser decorator
 *
 * Extracts the authenticated user from the request object (populated by JwtAuthGuard).
 * For non-skipped routes, TenantGuard enriches user.tenantId from DB when the JWT is stale.
 * For @SkipTenantGuard() routes (e.g. onboarding), the controller must handle missing tenantId.
 *
 * @example
 * async getProfile(@CurrentUser() user: UserPayload) {
 *   // user.tenantId may be null for new users during onboarding
 * }
 */
export const CurrentUser = createParamDecorator((data: unknown, ctx: ExecutionContext): JwtPayload => {
  const request = ctx.switchToHttp().getRequest<Request & { user?: JwtPayload }>();
  return request.user as JwtPayload;
});

/**
 * CurrentTenant decorator
 *
 * Extracts the tenant ID from the request context. TenantGuard populates request.tenantId
 * for all non-skipped routes. For @SkipTenantGuard() routes, this may return undefined.
 *
 * @example
 * async listProjects(@CurrentTenant() tenantId: string) {
 *   // tenantId is guaranteed for routes without @SkipTenantGuard()
 * }
 */
export const CurrentTenant = createParamDecorator((data: unknown, ctx: ExecutionContext): string | undefined => {
  const request = ctx.switchToHttp().getRequest<Request & { tenantId?: string; user?: JwtPayload }>();
  return request.tenantId ?? request.user?.tenantId;
});

/**
 * CurrentBackofficeUser decorator (EPIC-06, STORY-028)
 *
 * Extracts the authenticated staff member from the request object (populated by
 * BackofficeAuthGuard). Only meaningful on `back-office/*` routes guarded by
 * BackofficeAuthGuard — this is a wholly separate identity from CurrentUser/JwtPayload,
 * never joined to `users`. See ADR-001.
 *
 * @example
 * async getMe(@CurrentBackofficeUser() staff: BackofficeUserContext) {
 *   // staff.id/email/fullName/role — never passwordHash/mfaSecret
 * }
 */
export const CurrentBackofficeUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): BackofficeUserContext => {
    const request = ctx.switchToHttp().getRequest<RequestWithBackofficeUser>();
    return request.backofficeUser as BackofficeUserContext;
  },
);

/**
 * Roles decorator
 * Marks a route/controller with required roles
 * Usage: @Roles('admin', 'owner')
 */
export const Roles = (...roles: string[]) => SetMetadata('roles', roles);

/**
 * Public decorator
 * Marks a route as publicly accessible (no authentication required)
 * Usage: @Public()
 */
export const Public = () => SetMetadata('isPublic', true);

/**
 * SkipTenantGuard decorator
 * Marks a route that requires authentication but doesn't require tenant context
 * Used for onboarding routes where user is authenticated but hasn't set up tenant yet
 * Usage: @SkipTenantGuard()
 */
export const SkipTenantGuard = () => SetMetadata('skipTenantGuard', true);

/**
 * How a guest-readable endpoint is scoped (EPIC-02, STORY-015):
 * - `project`     — a route whose `param` (default `id`) is a project id; the guard
 *                   asserts the guest has access to that project.
 * - `task`        — `param` (default `id`) is a task id; the guard resolves the
 *                   owning project and asserts access.
 * - `file`        — `param` (default `id`) is a file id; ditto via the file's project.
 * - `projectList` — a cross-project project list; the guard attaches the guest's
 *                   allowed project ids to the request and the service filters.
 * - `taskList`    — a cross-project task list; same filtering contract.
 * - `self`        — session-scoped (`/my/*`, workspace list/switch); allowed, and the
 *                   guest's project ids are attached for services that intersect.
 */
export type GuestReadableScope = 'project' | 'task' | 'file' | 'projectList' | 'taskList' | 'self';

export interface GuestReadableDescriptor {
  scope: GuestReadableScope;
  /** Route param carrying the id to scope-check. Defaults to `id`. */
  param?: string;
}

export const GUEST_READABLE_KEY = 'guestReadable';

/**
 * GuestReadable decorator (EPIC-02, STORY-015)
 *
 * Marks the small allow-list of endpoints a `guest`-role user may reach. The
 * global GuestScopeGuard denies every other route for guests (deny-by-default),
 * and for the marked ones enforces the guest's `guest_project_access` scope.
 * A no-op for all non-guest roles.
 *
 * Usage: `@GuestReadable({ scope: 'project' })`
 */
export const GuestReadable = (descriptor: GuestReadableDescriptor) => SetMetadata(GUEST_READABLE_KEY, descriptor);

/**
 * GuestProjectIds param decorator
 *
 * The set of project ids the current guest may see, attached to the request by
 * GuestScopeGuard. `undefined` for non-guests (so services skip guest filtering);
 * an array (possibly empty) for guests, which list services MUST use to filter.
 */
export const GuestProjectIds = createParamDecorator((data: unknown, ctx: ExecutionContext): string[] | undefined => {
  const request = ctx.switchToHttp().getRequest<Request & { guestProjectIds?: string[] }>();
  return request.guestProjectIds;
});

/**
 * RequirePermission (EPIC-06, STORY-028)
 *
 * Re-exported here so back-office controllers import it from the same barrel as
 * `@Public()` / `@SkipTenantGuard()` rather than a deep path.
 */
export { RequirePermission, BACKOFFICE_PERMISSION_KEY } from './require-permission.decorator';

/**
 * Export JwtPayload interface for type safety
 */
export type { JwtPayload };
