import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR, APP_GUARD } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { LoggerModule } from 'nestjs-pino';
import { validateEnvironment } from './config/env.validation';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { TenantGuard } from './common/guards/tenant.guard';
import { GuestScopeGuard } from './common/guards/guest-scope.guard';
import { QueueModule } from './core/queue/queue.module';
import { AuthModule } from './modules/auth/auth.module';
import { OnboardingModule } from './modules/onboarding/onboarding.module';
import { IntegrationModule } from './modules/integration/integration.module';
import { TokenModule } from './modules/token/token.module';
import { TenantModule } from './modules/tenant/tenant.module';
import { UserModule } from './modules/user/user.module';
import { TeamModule } from './modules/team/team.module';
import { WorkspaceModule } from './modules/workspace/workspace.module';
import { GuestModule } from './modules/guest/guest.module';
import { InviteModule } from './modules/invite/invite.module';
import { BillingModule } from './modules/billing/billing.module';
import { ProjectModule } from './modules/project/project.module';
import { TaskModule } from './modules/task/task.module';
import { ActivityModule } from './modules/activity/activity.module';
import { EmailModule } from './modules/email/email.module';
import { CalendarModule } from './modules/calendar/calendar.module';
import { SettingsModule } from './modules/settings/settings.module';
import { ReminderModule } from './modules/reminder/reminder.module';
import { FileModule } from './modules/file/file.module';
import { SearchModule } from './modules/search/search.module';
import { WebSocketModule } from './modules/websocket/websocket.module';
import { NotificationModule } from './modules/notification/notification.module';
import { ChatModule } from './modules/chat/chat.module';
import { BackOfficeModule } from './modules/back-office/back-office.module';

@Module({
  imports: [
    // Global configuration with validation
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: (config) => validateEnvironment(config),
    }),

    // Pino logger configuration
    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        pinoHttp: {
          level: config.get<string>('LOG_LEVEL', 'info'),
          transport:
            config.get('NODE_ENV') === 'development'
              ? {
                  target: 'pino-pretty',
                  options: {
                    colorize: true,
                    singleLine: true,
                    translateTime: 'HH:MM:ss Z',
                    ignore: 'pid,hostname',
                  },
                }
              : undefined,
        },
      }),
    }),

    // BullMQ configuration
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get<string>('REDIS_HOST', 'localhost'),
          port: config.get<number>('REDIS_PORT', 6379),
          password: config.get<string>('REDIS_PASSWORD'),
        },
      }),
    }),

    // Queue module (provides Redis connection and queues)
    QueueModule,

    // Import feature modules here
    AuthModule,
    OnboardingModule,
    IntegrationModule,
    TokenModule,
    TenantModule,
    UserModule,
    TeamModule,
    WorkspaceModule,
    GuestModule,
    InviteModule,
    BillingModule,
    ProjectModule,
    TaskModule,
    ActivityModule,
    EmailModule,
    CalendarModule,
    SettingsModule,
    ReminderModule,
    FileModule,
    SearchModule,
    WebSocketModule,
    NotificationModule,
    ChatModule,
    // Back-office (EPIC-06)
    BackOfficeModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    /**
     * Global Guards
     * Guards are executed in the order they are registered.
     *
     * Execution Order:
     * 1. JwtAuthGuard - Validates JWT token, populates request.user with JWT payload (id, tenantId, email, role, etc.)
     * 2. TenantGuard - Extracts tenantId from request.user, attaches it to request.tenantId for RLS enforcement
     * 3. GuestScopeGuard - For role=guest: deny-by-default, read-only, project-scoped (EPIC-02)
     * 4. RolesGuard - per-route @Roles() using the live workspace role
     * 3. RolesGuard - Applied per-route via @UseGuards(RolesGuard) and @Roles() decorator
     *
     * Decorator Usage:
     * - @Public() - Skip JWT authentication and tenant validation (for public routes like auth endpoints)
     * - @SkipTenantGuard() - Require JWT auth but skip tenant validation (for onboarding routes)
     * - @Roles('admin') - Require specific user roles for access (after RolesGuard is applied)
     */
    // Global JWT authentication guard - validates tokens and populates request.user
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    // Global tenant context guard - extracts tenantId from JWT and enforces tenant isolation
    {
      provide: APP_GUARD,
      useClass: TenantGuard,
    },
    // Global guest scope guard (EPIC-02) - deny-by-default read-only project scoping for guests;
    // no-op for every other role. Runs after TenantGuard so request.workspaceRole/tenantId are set.
    {
      provide: APP_GUARD,
      useClass: GuestScopeGuard,
    },
    // Global exception filter
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
    // Global response transform interceptor
    {
      provide: APP_INTERCEPTOR,
      useClass: TransformInterceptor,
    },
  ],
})
export class AppModule {}
