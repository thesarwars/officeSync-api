import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

import type { BackofficeRole } from '../schema/backoffice-user.schema';

/**
 * Back-office access token claims (EPIC-06, STORY-037). `typ: 'backoffice'` is the same
 * isolation marker `BackofficeAuthGuard` and `JwtStrategy.validate` check for — see
 * ADR-001. Signed with `BACKOFFICE_JWT_SECRET` only.
 */
export interface BackofficeAccessTokenPayload {
  sub: string;
  email: string;
  role: BackofficeRole;
  typ: 'backoffice';
}

/**
 * Back-office refresh token claims. Carries `typ: 'backoffice'` for the same reason as
 * the access token, plus `use: 'refresh'` so an access token can never be accepted at
 * `POST refresh` on the strength of the secret alone — if the two secrets were ever
 * (mis)configured identically, this marker is what still tells them apart.
 */
export interface BackofficeRefreshTokenPayload {
  sub: string;
  typ: 'backoffice';
  use: 'refresh';
}

export interface IssuedBackofficeTokens {
  accessToken: string;
  refreshToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * BackOfficeTokenService (EPIC-06, STORY-037)
 *
 * Issues and verifies the back-office session tokens. `BackOfficeModule` registers its
 * `JwtModule.register({})` deliberately without a secret, so every call here passes its
 * secret explicitly — the injected `JwtService` must never be able to fall back to (or be
 * confused with) the customer app's `JwtService`/`JWT_SECRET`. See ADR-001.
 *
 * Secrets are read per call via a getter, not asserted in the constructor: throwing in the
 * constructor would fail DI at module init and take the whole API down the moment
 * `BACKOFFICE_JWT_SECRET`/`BACKOFFICE_REFRESH_SECRET` are unset, which is exactly the
 * failure mode STORY-028 fixed for `BackofficeAuthGuard`. Unconfigured means unavailable
 * (503) for this surface only, never open.
 */
@Injectable()
export class BackOfficeTokenService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async issueTokens(staff: { id: string; email: string; role: BackofficeRole }): Promise<IssuedBackofficeTokens> {
    const accessSecret = this.accessSecret;
    const refreshSecret = this.refreshSecret;
    if (!accessSecret || !refreshSecret) {
      throw new ServiceUnavailableException('Back-office is not configured');
    }

    // Parsed to seconds up front rather than handed to jsonwebtoken as a raw string: a
    // `number` is what both `JwtSignOptions['expiresIn']` and the response body want, and
    // it means the access token's `exp` claim and the `expiresIn` we report back are
    // computed from the exact same parse, not two independent ones.
    const accessExpiresInSeconds = this.parseExpiresToSeconds(
      this.configService.get<string>('BACKOFFICE_JWT_EXPIRES_IN', '8h'),
    );
    const refreshExpiresInSeconds = this.parseExpiresToSeconds(
      this.configService.get<string>('BACKOFFICE_REFRESH_EXPIRES_IN', '1d'),
    );

    const accessPayload: BackofficeAccessTokenPayload = {
      sub: staff.id,
      email: staff.email,
      role: staff.role,
      typ: 'backoffice',
    };
    const refreshPayload: BackofficeRefreshTokenPayload = {
      sub: staff.id,
      typ: 'backoffice',
      use: 'refresh',
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: accessSecret,
        expiresIn: accessExpiresInSeconds,
        algorithm: 'HS256',
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: refreshSecret,
        expiresIn: refreshExpiresInSeconds,
        algorithm: 'HS256',
      }),
    ]);

    return {
      accessToken,
      refreshToken,
      expiresIn: accessExpiresInSeconds,
    };
  }

  /**
   * Verifies a refresh token against the refresh secret only (an access token, even a
   * genuine one, is signed with a different secret and already fails here) and additionally
   * requires the `typ`/`use` markers, so a token shaped like an access token is rejected
   * even in the degenerate case where both secrets were misconfigured to the same value.
   */
  async verifyRefreshToken(token: string): Promise<{ sub: string }> {
    const refreshSecret = this.refreshSecret;
    if (!refreshSecret) {
      throw new ServiceUnavailableException('Back-office is not configured');
    }

    let payload: BackofficeRefreshTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<BackofficeRefreshTokenPayload>(token, {
        secret: refreshSecret,
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Uuid-shape check before `sub` can ever reach a caller's `eq(id, ...)`: a non-uuid
    // raises Postgres 22P02, which the global exception filter would surface as a 500
    // carrying the SQL text and its parameter values. Same rationale as BackofficeAuthGuard.
    if (payload.typ !== 'backoffice' || payload.use !== 'refresh' || !isUuid(payload.sub)) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    return { sub: payload.sub };
  }

  private get accessSecret(): string | undefined {
    return this.configService.get<string>('BACKOFFICE_JWT_SECRET');
  }

  private get refreshSecret(): string | undefined {
    return this.configService.get<string>('BACKOFFICE_REFRESH_SECRET');
  }

  /**
   * Parse an expiration string (e.g. "30s", "8h", "1d") into seconds. Mirrors
   * `AuthService.parseExpires` (`src/modules/auth/auth.service.ts`) exactly — kept as a
   * private copy rather than a shared util because nothing else in the back-office module
   * needs it, and the two identities are deliberately not wired together. See ADR-001.
   */
  private parseExpiresToSeconds(value: string): number {
    const match = value.match(/^(\d+)([smhd])$/);
    if (!match) return parseInt(value, 10);
    const num = parseInt(match[1], 10);
    const unit = match[2];
    switch (unit) {
      case 's':
        return num;
      case 'm':
        return num * 60;
      case 'h':
        return num * 60 * 60;
      case 'd':
        return num * 60 * 60 * 24;
      default:
        return num;
    }
  }
}
