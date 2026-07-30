import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService } from '../auth.service';
import { UserPayload } from '../dto/auth.dto';

/**
 * A verified JWT payload may additionally carry the back-office `typ` claim if (and only if) it
 * was actually signed by BACKOFFICE_JWT_SECRET — see JwtStrategy.validate below for why this
 * type exists at all. Customer tokens never set `typ`, so this is additive to UserPayload, not a
 * loosening of it.
 */
type JwtPayloadWithType = UserPayload & { typ?: string };

/**
 * JWT Strategy for Passport
 * Validates JWT tokens and attaches user to request
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private configService: ConfigService,
    private authService: AuthService,
  ) {
    const secret = configService.get<string>('JWT_SECRET');
    if (!secret) {
      throw new Error('JWT_SECRET is not configured');
    }

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
      algorithms: ['HS256'],
    });
  }

  /**
   * Validate JWT payload and return user
   */
  async validate(payload: JwtPayloadWithType): Promise<UserPayload> {
    // Defence in depth against ADR-001's back-office/customer identity split: the two token
    // families are already signed with different secrets, so a back-office token should never
    // verify here at all. This rejects it a second time on the `typ` claim in case that first
    // layer is ever weakened (e.g. secrets accidentally aligned), rather than relying on it alone.
    if (payload.typ === 'backoffice') {
      throw new UnauthorizedException('Invalid token');
    }

    try {
      // Verify user still exists and is active
      const user = await this.authService.validateUser(payload.id);

      if (!user) {
        throw new UnauthorizedException('User not found or inactive');
      }

      // Return payload to be attached to request.user
      return {
        id: payload.id,
        tenantId: payload.tenantId,
        email: payload.email,
        displayName: payload.displayName,
        role: payload.role,
        msUserId: payload.msUserId,
      };
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
  }
}
