import { Injectable, CanActivate, ExecutionContext, UnauthorizedException, Inject } from '@nestjs/common';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { integrations } from '../../schema';
import type { UserPayload } from '../../modules/auth/dto/auth.dto';

/**
 * Outlook Integration Guard
 * 
 * Ensures user has active MS Outlook integration before accessing email/calendar endpoints
 * Protects: /email/*, /calendar/*, /projects/:id/emails/*, /tasks/:id/messages/*
 */
@Injectable()
export class OutlookIntegrationGuard implements CanActivate {
  constructor(@Inject(DRIZZLE_CLIENT) private db: Database) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user: UserPayload = request.user;

    if (!user || !user.id) {
      throw new UnauthorizedException('Authentication required');
    }

    // Check if user has active ms_outlook integration
    const integration = await this.db.query.integrations.findFirst({
      where: and(
        eq(integrations.userId, user.id),
        eq(integrations.type, 'ms_outlook'),
        eq(integrations.status, 'connected'),
        isNull(integrations.deletedAt),
      ),
    });

    if (!integration) {
      throw new UnauthorizedException(
        'Microsoft Outlook integration required. Please integrate MS Outlook from settings.',
      );
    }

    return true;
  }
}
