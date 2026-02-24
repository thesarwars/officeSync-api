import { Module, forwardRef } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import type { StringValue } from 'ms';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { DatabaseModule } from '../../core/db';
import { UserModule } from '../user/user.module';
import { TenantModule } from '../tenant/tenant.module';
import { InviteModule } from '../invite/invite.module';
import { TeamModule } from '../team/team.module';
import { TokenModule } from '../token/token.module';
import { FileModule } from '../file/file.module';

/**
 * Auth Module
 * Handles Microsoft OAuth2 authentication and JWT token management
 */
@Module({
  imports: [
    // Database module for Drizzle client
    DatabaseModule,

    // User and Tenant modules for service dependencies
    UserModule,
    TenantModule,
    forwardRef(() => InviteModule), // Use forwardRef to prevent circular dependency
    TeamModule,

    // Token module for Microsoft token persistence
    TokenModule,

    // File module for avatar storage
    FileModule,

    // Passport module for authentication strategies
    PassportModule.register({ defaultStrategy: 'jwt' }),

    // JWT module with async configuration
    JwtModule.registerAsync({
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_SECRET'),
        signOptions: {
          expiresIn: config.get<StringValue>('JWT_EXPIRES_IN', '1d'),
          algorithm: 'HS256',
        },
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, JwtAuthGuard],
  exports: [AuthService, JwtAuthGuard, PassportModule, JwtModule],
})
export class AuthModule {}
