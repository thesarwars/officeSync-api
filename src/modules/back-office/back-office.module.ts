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
import { BillingEventsService } from './billing/billing-events.service';
import { OrganizationBillingService } from './billing/organization-billing.service';
import { SubscriptionActivityService } from './billing/subscription-activity.service';
import { SubscriptionOverviewService } from './billing/subscription-overview.service';
import { BackOfficePlansController } from './plans/back-office-plans.controller';
import { BackOfficePlansService } from './plans/back-office-plans.service';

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
 * Does not import `BillingModule`/`WorkspaceModule`. `SubscriptionOverviewService`,
 * `BillingEventsService`, `OrganizationBillingService` and `SubscriptionActivityService`
 * (STORY-029/030/031/032) query
 * `tenants`/`subscriptions`/`plans`/`invoices`/`billingHistory`/`workspaceMembers`/`projects`
 * directly through the Drizzle client from `DatabaseModule`, so no `WorkspaceModule` edge is
 * needed. STORY-030 *does* inject two `BillingModule` providers — `StripeService` for the card
 * read and `EntitlementsService` for `effectiveLimits` — but `BillingModule` is `@Global()`
 * (EPIC-03 made it so every limit-bound path could reach `EntitlementsService`), so both
 * resolve here with no import: adding one would be a redundant edge, not a fix.
 *
 * Not `@Global()` and exports nothing: there is deliberately no edge between staff
 * identity and customer identity (no import of/export into `AuthModule`).
 *
 * STORY-037 adds `BackOfficeAuthController` (login/refresh/logout/me/change-password)
 * plus its three providers: `BackOfficeAuthService` (the orchestration — indistinguishable
 * login failures, lockout, audit), `BackOfficeTokenService` (issues/verifies the
 * BACKOFFICE_JWT_SECRET/BACKOFFICE_REFRESH_SECRET token pair), and
 * `BackOfficeLoginThrottleService` (the Redis-backed per-IP brute-force throttle).
 *
 * `BackOfficePlansController` is the first **write** surface here. It edits `plans`, which
 * `BillingModule` also reads, but it needs no import for the same reason the services above
 * need none: it goes through the Drizzle client from `DatabaseModule` directly. The write
 * itself is gated on `plans.manage`, held only by `finance` and `super_admin`.
 */
@Module({
  imports: [DatabaseModule, JwtModule.register({})],
  controllers: [BackOfficeAuthController, BackOfficeBillingController, BackOfficePlansController],
  providers: [
    BackOfficeAuditService,
    BackOfficePlansService,
    BackofficeAuthGuard,
    BackofficePermissionsGuard,
    BackOfficeAuthService,
    BackOfficeTokenService,
    BackOfficeLoginThrottleService,
    SubscriptionOverviewService,
    BillingEventsService,
    OrganizationBillingService,
    SubscriptionActivityService,
  ],
})
export class BackOfficeModule {}
