import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';

/**
 * JWT Authentication Guard
 * Extends Passport AuthGuard to handle public routes
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private reflector: Reflector) {
    super();
  }

  /**
   * Check if route is marked as public
   */
  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [context.getHandler(), context.getClass()]);

    if (isPublic) {
      return true; // Skip authentication for public routes
    }

    return super.canActivate(context);
  }

  /**
   * Handle authentication errors
   */
  handleRequest<TUser = any>(
    err: Error | null,
    user: TUser | false,
    info: any,
    context: ExecutionContext,
  ): TUser | null {
    if (err || !user) {
      const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [
        context.getHandler(),
        context.getClass(),
      ]);

      if (isPublic) {
        return null; // Allow public access
      }

      throw new UnauthorizedException(err?.message || 'Authentication required');
    }

    return user as TUser;
  }
}
