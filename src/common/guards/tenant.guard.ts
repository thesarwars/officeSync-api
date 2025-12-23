import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserService } from 'src/modules/user/user.service';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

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

  constructor(
    private readonly reflector: Reflector,
    private readonly userService: UserService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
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

    const request = context.switchToHttp().getRequest<{ user?: JwtPayload; tenantId?: string }>();
    const user = request.user as JwtPayload;

    // Ensure user is authenticated
    if (!user) {
      this.logger.warn(`TenantGuard blocked: no user found on request`);
      throw new UnauthorizedException('User not authenticated. JWT token is required.');
    }

    // If tenantId is missing, try to fetch it from DB
    if (!user.tenantId && user.id) {
      this.logger.debug(`TenantGuard: tenantId missing, fetching from DB for user=${user.id}`);

      const tenantId = await this.userService.getUserTenantId(user.id);

      if (!tenantId) {
        this.logger.warn(`TenantGuard blocked: user ${JSON.stringify(user)} missing tenantId`);
        throw new ForbiddenException(
          'Workspace context is required. Please complete onboarding to set up your organization.',
        );
      }

      user.tenantId = tenantId;
      this.logger.debug(`TenantGuard enriched user with tenantId=${tenantId}`);
    }

    // Attach tenantId to request for downstream services
    request.tenantId = user.tenantId;
    this.logger.debug(`TenantGuard passed: tenantId=${user.tenantId}`);

    return true;
  }
}
