import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
  ServiceUnavailableException,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { and, eq, isNull } from 'drizzle-orm';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { backofficeUsers } from '../../modules/back-office/schema/backoffice-user.schema';
import type {
  RequestWithBackofficeUser,
  BackofficeUserContext,
} from '../../modules/back-office/backoffice-request.interface';

/**
 * The decoded shape of a back-office JWT. `typ: 'backoffice'` is the isolation marker:
 * a customer JWT is signed with a different secret (JWT_SECRET, not
 * BACKOFFICE_JWT_SECRET) AND carries no `typ` claim at all, so it can never satisfy
 * both the signature check and this claim check.
 */
interface BackofficeJwtPayload {
  sub: string;
  typ: string;
}

/**
 * BackofficeAuthGuard (EPIC-06, STORY-028)
 *
 * Authenticates OfficeSync internal staff against the separate `backoffice_users`
 * identity. Deliberately bypasses Passport/JwtAuthGuard entirely — staff are not
 * `users` rows and must never be reachable with a customer session token or vice
 * versa. See ADR-001.
 *
 * - Extracts the Bearer token manually from the Authorization header (no passport
 *   strategy involved).
 * - Verifies it with `BACKOFFICE_JWT_SECRET` (HS256 only) and requires the `typ`
 *   claim to equal `'backoffice'`.
 * - Re-loads the `backoffice_users` row on every request
 *   (`WHERE id = sub AND is_active = true AND deleted_at IS NULL`) so a
 *   deactivated/soft-deleted staff account loses access on its very next call, even
 *   though the token itself is still cryptographically valid until it expires.
 * - Attaches only the non-secret columns (id, email, fullName, role, isActive,
 *   mustChangePassword) to `request.backofficeUser` — never `passwordHash` or
 *   `mfaSecret` — caching it there so `BackofficePermissionsGuard`, which runs after
 *   this guard, doesn't re-query.
 *
 * Never leaks which failure occurred beyond the 401/403 split: a missing/invalid
 * token or wrong `typ` claim is 401 Unauthorized (the token itself is unusable);
 * a token that verifies but whose account is inactive, soft-deleted, or gone is
 * 403 Forbidden (the token is valid, access is not).
 */
@Injectable()
export class BackofficeAuthGuard implements CanActivate {
  private readonly secret: string | undefined;

  constructor(
    private readonly jwtService: JwtService,
    configService: ConfigService,
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
  ) {
    // Read, don't assert. Throwing here would fail DI at module init and take the whole
    // API down on any deployment that hasn't provisioned the new secret yet — EPIC-06 is
    // required to be purely additive to the customer application. Instead the back office
    // alone fails closed, per request, below.
    this.secret = configService.get<string>('BACKOFFICE_JWT_SECRET');
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithBackofficeUser>();

    if (!this.secret) {
      // Unconfigured means unavailable, never open.
      throw new ServiceUnavailableException('Back-office is not configured');
    }

    const token = this.extractToken(request.headers.authorization);
    if (!token) {
      throw new UnauthorizedException('Back-office authentication required');
    }

    let payload: BackofficeJwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<BackofficeJwtPayload>(token, {
        secret: this.secret,
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedException('Back-office authentication required');
    }

    // A uuid-shape check before the query, not just a truthiness check: `sub` goes
    // straight into `eq(backofficeUsers.id, ...)`, and a non-uuid raises Postgres 22P02,
    // which the global exception filter would surface as a 500 carrying the SQL text and
    // its parameter values.
    if (payload.typ !== 'backoffice' || !isUuid(payload.sub)) {
      throw new UnauthorizedException('Back-office authentication required');
    }

    const [staff] = await this.db
      .select({
        id: backofficeUsers.id,
        email: backofficeUsers.email,
        fullName: backofficeUsers.fullName,
        role: backofficeUsers.role,
        isActive: backofficeUsers.isActive,
        mustChangePassword: backofficeUsers.mustChangePassword,
      })
      .from(backofficeUsers)
      .where(
        and(eq(backofficeUsers.id, payload.sub), eq(backofficeUsers.isActive, true), isNull(backofficeUsers.deletedAt)),
      )
      .limit(1);

    if (!staff) {
      throw new ForbiddenException('Back-office access required');
    }

    const backofficeUser: BackofficeUserContext = staff;
    request.backofficeUser = backofficeUser;

    return true;
  }

  /** Manual Bearer-token extraction — no passport strategy backs this guard. */
  private extractToken(authorizationHeader: string | undefined): string | null {
    if (!authorizationHeader) {
      return null;
    }
    const [scheme, token] = authorizationHeader.split(' ');
    // Case-insensitive scheme, matching passport's `fromAuthHeaderAsBearerToken` on the
    // customer surface — otherwise `authorization: bearer <token>` works on one surface
    // and 401s on the other.
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      return null;
    }
    return token;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}
