import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { DatabaseModule } from '../../core/db';
import { BackofficeAuthGuard } from '../../common/guards/backoffice-auth.guard';
import { BackofficePermissionsGuard } from '../../common/guards/backoffice-permissions.guard';
import { BackOfficeAuditService } from './audit/back-office-audit.service';
import { BackOfficeAuthController } from './auth/back-office-auth.controller';
import { BackOfficeAuthService } from './auth/back-office-auth.service';
import { BackOfficeTokenService } from './auth/back-office-token.service';
import { BackOfficeLoginThrottleService } from './auth/back-office-login-throttle.service';
import { BackOfficeBillingController } from './billing/back-office-billing.controller';

/**
 * Back-office module (EPIC-06, STORY-028): staff identity, guards, permission map, and
 * the `back-office/*` controllers that read cross-tenant data for internal staff.
 *
 * `JwtModule.register({})` — deliberately unconfigured. `BackofficeAuthGuard` resolves
 * `BACKOFFICE_JWT_SECRET` itself, per call, from `ConfigService`; nothing here registers
 * a module-wide secret. That keeps the back-office `JwtService` unable to ever silently
 * fall back to (or be swapped with) the customer `JwtModule`'s secret from `AuthModule` —
 * the two identities must stay cryptographically unrelated. See ADR-001.
 *
 * Does not import `BillingModule`/`WorkspaceModule`: nothing in this story reads
 * subscriptions, invoices, or workspace membership — the `me` probe route only needs
 * `backoffice_users` + the audit log. STORY-029/030 add those imports when the real
 * cross-tenant billing/organization endpoints land.
 *
 * Not `@Global()` and exports nothing: there is deliberately no edge between staff
 * identity and customer identity (no import of/export into `AuthModule`).
 *
 * STORY-037 adds `BackOfficeAuthController` (login/refresh/logout/me/change-password)
 * plus its three providers: `BackOfficeAuthService` (the orchestration — indistinguishable
 * login failures, lockout, audit), `BackOfficeTokenService` (issues/verifies the
 * BACKOFFICE_JWT_SECRET/BACKOFFICE_REFRESH_SECRET token pair), and
 * `BackOfficeLoginThrottleService` (the Redis-backed per-IP brute-force throttle).
 */
@Module({
  imports: [DatabaseModule, JwtModule.register({})],
  controllers: [BackOfficeAuthController, BackOfficeBillingController],
  providers: [
    BackOfficeAuditService,
    BackofficeAuthGuard,
    BackofficePermissionsGuard,
    BackOfficeAuthService,
    BackOfficeTokenService,
    BackOfficeLoginThrottleService,
  ],
})
export class BackOfficeModule {}
