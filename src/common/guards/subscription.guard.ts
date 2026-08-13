import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { tenants } from '../../modules/tenant/schema/tenant.schema';

/**
 * SubscriptionGuard
 * Ensures user's tenant has an active subscription
 * - Allows access if tenant.status is 'trial' or 'active'
 * - Blocks access if status is 'onboarding', 'cancelled', or 'suspended'
 *
 * This guard should be applied globally via APP_GUARD in app.module.ts
 * Execution order: JwtAuthGuard → TenantGuard → SubscriptionGuard → RolesGuard
 *
 * Decorators:
 * - @Public() - Skip this guard (and all previous guards)
 * - @SkipSubscriptionGuard() - Skip subscription validation
 */
@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Check if route is marked as public
    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [context.getHandler(), context.getClass()]);

    if (isPublic) {
      return true;
    }

    // Check if route explicitly skips subscription guard
    const skipSubscriptionGuard = this.reflector.getAllAndOverride<boolean>('skipSubscriptionGuard', [
      context.getHandler(),
      context.getClass(),
    ]);

    if (skipSubscriptionGuard) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request & { user?: { tenantId?: string }; tenantId?: string }>();
    const user = request.user as { tenantId?: string } | undefined;

    // User should be authenticated and have tenant context at this point
    if (!user) {
      throw new UnauthorizedException('User not authenticated');
    }

    if (!user.tenantId) {
      throw new ForbiddenException('Tenant context is required. Please complete onboarding first.');
    }

    // Fetch tenant to check subscription status
    const [tenant] = await this.db
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, user.tenantId), isNull(tenants.deletedAt)))
      .limit(1);

    if (!tenant) {
      throw new ForbiddenException('Tenant not found');
    }

    // Check subscription status.
    //
    // `trial` is kept in the allow-list even though nothing produces it any more: the
    // trial plan is gone, onboarding lands a tenant on `active`, and migration 0030
    // moved the historical rows. Dropping it here would only change behaviour for a
    // tenant that somehow still holds the status — and locking that tenant out of the
    // product is the wrong way to find out.
    const validStatuses = ['trial', 'active'];

    if (!validStatuses.includes(tenant.status)) {
      // Provide specific error messages based on status
      if (tenant.status === 'onboarding') {
        throw new ForbiddenException('Please complete the onboarding process to access this resource.');
      } else if (tenant.status === 'cancelled') {
        throw new ForbiddenException(
          'Your subscription has been cancelled. Please renew your subscription to access this resource.',
        );
      } else if (tenant.status === 'suspended') {
        throw new ForbiddenException(
          'Your subscription is suspended. Please contact support or update your payment method.',
        );
      } else {
        throw new ForbiddenException(
          `Your subscription status (${tenant.status}) does not allow access to this resource.`,
        );
      }
    }

    // All checks passed
    return true;
  }
}
