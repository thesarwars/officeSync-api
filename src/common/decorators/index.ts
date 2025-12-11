import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import { UserService } from '../../modules/user/user.service';

/**
 * CurrentUser decorator
 *
 * Extracts the authenticated user from the request. For new users during onboarding,
 * their JWT token may have a stale tenantId (null). In those cases, this decorator
 * automatically fetches the current tenant from the database.
 *
 * The result is cached on the request object to avoid multiple database calls within
 * the same request lifecycle. Each HTTP request has its own isolated cache.
 *
 * @example
 * async getProfile(@CurrentUser() user: UserPayload) {
 *   // user.tenantId will be populated even if JWT token is stale
 * }
 */
export const CurrentUser = createParamDecorator(async (data: unknown, ctx: ExecutionContext): Promise<JwtPayload> => {
  const request = ctx.switchToHttp().getRequest<Request & { user?: JwtPayload; _enrichedUser?: JwtPayload }>();
  const user = request.user as JwtPayload;

  if (!user) {
    return user;
  }

  // Most requests already have tenantId in the token - return immediately
  if (user.tenantId) {
    return user;
  }

  // For new users without a tenant yet, check if we've already fetched it in this request
  if (request._enrichedUser && request._enrichedUser.id === user.id) {
    return request._enrichedUser;
  }

  // Fetch the user's current tenant from the database
  try {
    const app = ctx.switchToHttp().getRequest().app;
    const moduleRef = app.get(ModuleRef, { strict: false });
    const userService = await moduleRef.resolve(UserService);
    const freshTenantId = await userService.getUserTenantId(user.id);

    if (freshTenantId) {
      // Cache it on the request to avoid fetching again
      request._enrichedUser = { ...user, tenantId: freshTenantId };
      return request._enrichedUser;
    }
  } catch {
    // If something goes wrong, just return the user as-is
  }

  return user;
});

/**
 * CurrentTenant decorator
 *
 * Extracts the tenant ID from the request context. For new users during onboarding,
 * their JWT token may not have a tenant yet. In those cases, this decorator fetches
 * the current tenant from the database.
 *
 * The result is cached on the request object to avoid multiple database calls. Each
 * HTTP request has its own isolated cache, so there's no cross-user data leakage.
 *
 * @example
 * async listProjects(@CurrentTenant() tenantId: string) {
 *   // tenantId will be populated even if user just created their tenant
 * }
 */
export const CurrentTenant = createParamDecorator(
  async (data: unknown, ctx: ExecutionContext): Promise<string | undefined> => {
    const request = ctx
      .switchToHttp()
      .getRequest<
        Request & { tenantId?: string; user?: JwtPayload; _enrichedTenant?: string; _enrichedTenantUserId?: string }
      >();

    // Check if tenantId is already available
    if (request.tenantId) {
      return request.tenantId;
    }
    if (request.user?.tenantId) {
      return request.user.tenantId;
    }

    // No tenant in the request - likely a new user during onboarding
    const user = request.user;
    if (!user) {
      return undefined;
    }

    // Check if we've already fetched it in this request
    if (request._enrichedTenant && request._enrichedTenantUserId === user.id) {
      return request._enrichedTenant;
    }

    // Fetch the user's current tenant from the database
    try {
      const app = ctx.switchToHttp().getRequest().app;
      const moduleRef = app.get(ModuleRef, { strict: false });
      const userService = await moduleRef.resolve(UserService);
      const freshTenantId = await userService.getUserTenantId(user.id);

      if (freshTenantId) {
        // Cache it on the request with the user ID for validation
        request._enrichedTenant = freshTenantId;
        request._enrichedTenantUserId = user.id;
        request.tenantId = freshTenantId;
        return freshTenantId;
      }
    } catch {
      // If something goes wrong, gracefully return undefined
    }

    return undefined;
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
 * Export JwtPayload interface for type safety
 */
export type { JwtPayload };
