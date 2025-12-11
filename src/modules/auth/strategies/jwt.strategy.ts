import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService } from '../auth.service';
import { UserPayload } from '../dto/auth.dto';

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
  async validate(payload: UserPayload): Promise<UserPayload> {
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
