import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';

/**
 * TenantGuard
 *
 * Ensures every authenticated request carries a valid tenant context.
 * Execution order: JwtAuthGuard → TenantGuard → RolesGuard
 *
 * Decorators:
 * - @Public()         → Skip JwtAuthGuard + TenantGuard
 * - @SkipTenantGuard() → Skip tenant validation (e.g. onboarding routes)
 */
@Injectable()
export class TenantGuard implements CanActivate {
  private readonly logger = new Logger(TenantGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean | Promise<boolean> | Observable<boolean> {
    const handler = context.getHandler();
    const targetClass = context.getClass();

    // Skip guard if route is marked public
    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [handler, targetClass]);
    if (isPublic) {
      this.logger.debug(`TenantGuard skipped: route marked as public`);
      return true;
    }

    // Skip tenant validation if explicitly requested
    const skipTenantGuard = this.reflector.getAllAndOverride<boolean>('skipTenantGuard', [handler, targetClass]);
    if (skipTenantGuard) {
      this.logger.debug(`TenantGuard skipped: route marked with @SkipTenantGuard`);
      return true;
    }

    const request = context.switchToHttp().getRequest<{ user?: { tenantId?: string }; tenantId?: string }>();
    const user = request.user;

    // Ensure user is authenticated
    if (!user) {
      this.logger.warn(`TenantGuard blocked: no user found on request`);
      throw new UnauthorizedException('User not authenticated. JWT token is required.');
    }

    // Ensure tenant context exists
    if (!user.tenantId) {
      this.logger.warn(`TenantGuard blocked: user ${JSON.stringify(user)} missing tenantId`);
      throw new ForbiddenException(
        'Workspace context is required. Please complete onboarding to set up your organization.',
      );
    }

    // Attach tenantId to request for downstream services
    request.tenantId = user.tenantId;
    this.logger.debug(`TenantGuard passed: tenantId=${user.tenantId}`);

    return true;
  }
}
