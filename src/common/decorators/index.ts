import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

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
 * Export JwtPayload interface for type safety
 */
export type { JwtPayload };
