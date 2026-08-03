import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { backofficeUsers } from '../schema/backoffice-user.schema';
import type { BackofficeUser } from '../schema/backoffice-user.schema';
import { hashBackofficePassword, verifyBackofficePassword } from '../backoffice-password.util';
import { permissionsForRole } from '../backoffice-permissions.constants';
import type { BackofficeUserContext } from '../backoffice-request.interface';
import { BackOfficeAuditService } from '../audit/back-office-audit.service';
import { BackOfficeTokenService } from './back-office-token.service';
import { BackOfficeLoginThrottleService } from './back-office-login-throttle.service';
import type {
  BackOfficeChangePasswordDto,
  BackOfficeLoginDto,
  BackOfficeProfileDto,
  BackOfficeRefreshDto,
  BackOfficeSessionResponseDto,
} from './dto/back-office-auth.dto';

/** The single 401 body for every indistinguishable login failure. See the class doc. */
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

/**
 * Shared by the per-account lockout and the per-IP throttle so the two are
 * indistinguishable from each other and, together with the differing status code (429
 * vs 401), neither leaks whether a submitted email belongs to a real account.
 */
const LOCKED_MESSAGE = 'Too many failed login attempts. Please try again later.';

/**
 * A password nothing hashes to, used only so `verifyBackofficePassword` has an
 * Argon2id hash to run its full cost against when there is no real one (unknown
 * email, inactive/soft-deleted account). Never compared against anything meaningful.
 */
const TIMING_EQUALISATION_PASSWORD = 'x7$Qw2!zR9#mK4^vL6&pJ1@nH8*bF3%tY5';

/**
 * Computed once, lazily, at first use — never per request. `hashBackofficePassword`
 * is deliberately slow (Argon2id); module scope (not a class field) means every
 * `BackOfficeAuthService` instance in the process — there is normally exactly one —
 * shares the same promise instead of paying the cost again.
 */
let dummyHashPromise: Promise<string> | undefined;

/**
 * The rejection handler is not optional. Memoising the promise without it means one
 * transient `hash()` failure — Argon2id allocates ~19 MiB per call, so a login burst can
 * OOM it — poisons the cache for the life of the process. Every later unknown-email login
 * would then reject with a raw `Error`, which `http-exception.filter.ts` turns into a 500
 * echoing the argon2 message, while an existing email still returns a clean 401: a
 * one-request account oracle plus an internal-error leak.
 */
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashBackofficePassword(TIMING_EQUALISATION_PASSWORD).catch((error: unknown) => {
      dummyHashPromise = undefined;
      throw error instanceof Error ? error : new Error(String(error));
    });
  }
  return dummyHashPromise;
}

/**
 * BackOfficeAuthService (EPIC-06, STORY-037)
 *
 * Issues and manages back-office staff sessions: login, refresh, logout, profile, and
 * password rotation. See ADR-001 for why this identity is physically separate from the
 * customer app's `AuthService`.
 *
 * **Indistinguishable login failures.** Unknown email, an inactive row, a soft-deleted
 * row, and a wrong password all resolve to the same {@link INVALID_CREDENTIALS_MESSAGE}
 * 401, and all four run an Argon2 verify — against the real hash when the account is
 * usable, otherwise against the module-level dummy hash — so a timing attack cannot
 * separate "no such account" from "wrong password". An account lock and the per-IP
 * throttle share {@link LOCKED_MESSAGE} and 429 for the same reason, one level up: they
 * are indistinguishable from *each other*.
 */
@Injectable()
export class BackOfficeAuthService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly configService: ConfigService,
    private readonly logger: Logger,
    private readonly tokenService: BackOfficeTokenService,
    private readonly throttleService: BackOfficeLoginThrottleService,
    private readonly auditService: BackOfficeAuditService,
  ) {}

  async login(
    dto: BackOfficeLoginDto,
    ip: string | null,
    userAgent: string | null,
  ): Promise<BackOfficeSessionResponseDto> {
    const email = dto.email.trim().toLowerCase();
    const throttleKey = ip ?? 'unknown';

    // The IP counter is checked first and needs no identity context.
    if (await this.throttleService.isIpThrottled(throttleKey)) {
      this.logger.warn(
        { action: 'auth.login.locked', ip, userAgent, reason: 'ip_throttled' },
        'Back-office login rejected: per-IP throttle tripped',
      );
      throw this.lockedException();
    }

    const [user] = await this.db.select().from(backofficeUsers).where(eq(backofficeUsers.email, email)).limit(1);

    if (!user) {
      // The identity counter is keyed on the *submitted* email rather than a resolved row,
      // which is what makes 429 reachable for an address that has no account at all. Without
      // it the Postgres lockout — which can only fire for a row that exists and is active —
      // turns "429 after N tries" into a five-request oracle for which addresses are live
      // staff. See BackOfficeLoginThrottleService.
      if (await this.throttleService.isIdentityThrottled(email)) {
        throw this.lockedException();
      }
      // Timing equalisation even though there is nothing to attribute this to.
      await verifyBackofficePassword(await getDummyHash(), dto.password);
      await this.throttleService.recordFailure(throttleKey, email);
      // `backoffice_audit_logs.actor_backoffice_user_id` is NOT NULL -> backoffice_users.id,
      // and there is no row here to reference. Inventing a placeholder uuid would point the
      // FK at a row that doesn't exist (or, worse, one that later does); making the column
      // nullable would weaken every other actor-attributed row in the table. Neither is
      // acceptable, so an unknown-email attempt gets a pino line only, never a DB row.
      this.logger.warn(
        { action: 'auth.login.failure', ip, userAgent },
        'Back-office login failed: no matching account (no audit row - no actor to attribute it to)',
      );
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    const isUsable = user.isActive && user.deletedAt === null;
    const lockActive = user.lockedUntil !== null && user.lockedUntil.getTime() > Date.now();
    // A lock that has run out must also clear the counter it left behind. Otherwise the
    // counter stays at maxAttempts forever and the very next wrong password re-locks
    // immediately, so one lockout turns into a permanent denial of service: an attacker
    // sends five wrong passwords and then one every lock-window, and the real operator can
    // never sign in again. The AC says five *consecutive* failures.
    const lockExpired = user.lockedUntil !== null && !lockActive;

    // For an account that exists, the Postgres lock is the authoritative control, so its
    // expiry also resets the Redis identity counter. Otherwise the identity counter — whose
    // threshold matches the account threshold, so an address with no account reaches 429 at
    // the same point and stays indistinguishable — would keep 429ing a legitimate operator for
    // the remainder of its own window after their lock had already lifted. This is why the
    // identity check for a *known* account happens below, after this reset, rather than up
    // front with the IP check.
    if (isUsable && lockExpired) {
      await this.throttleService.clear(throttleKey, email);
    } else if (await this.throttleService.isIdentityThrottled(email)) {
      throw this.lockedException();
    }

    if (isUsable && lockActive) {
      void this.auditFailure(user.id, 'auth.login.locked', ip, userAgent);
      await this.throttleService.recordFailure(throttleKey, email);
      throw this.lockedException();
    }

    const hashToVerify = isUsable ? user.passwordHash : await getDummyHash();
    const passwordValid = await verifyBackofficePassword(hashToVerify, dto.password);

    // `mfa_enabled` ships as a column in STORY-028 but the TOTP enrol/verify flow does not
    // exist yet. Honouring the flag by failing closed is the only safe reading: if someone
    // sets it expecting protection, they must get a denial, not a password-only login that
    // silently ignores it. Nothing legitimately sets it today (the CLI never does), so this
    // path is unreachable in practice until the TOTP story lands.
    if (isUsable && passwordValid && user.mfaEnabled) {
      this.logger.warn(
        { action: 'auth.login.failure', ip, userAgent, reason: 'mfa_required_but_unimplemented' },
        'Back-office login refused: mfa_enabled is set but no TOTP flow exists yet',
      );
      void this.auditFailure(user.id, 'auth.login.failure', ip, userAgent);
      await this.throttleService.recordFailure(throttleKey, email);
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    if (!isUsable || !passwordValid) {
      // Recorded on every failing path, whether or not there is an account to attribute it
      // to, so probing addresses that do not exist is not free.
      await this.throttleService.recordFailure(throttleKey, email);

      if (isUsable) {
        const locked = await this.registerFailedAttempt(user.id, lockExpired);
        if (locked) {
          void this.auditFailure(user.id, 'auth.login.locked', ip, userAgent);
          throw this.lockedException();
        }
      }
      // Never distinguishes inactive/deleted/wrong-password in the row itself.
      void this.auditFailure(user.id, 'auth.login.failure', ip, userAgent);
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    await this.db
      .update(backofficeUsers)
      .set({ failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date(), lastLoginIp: ip })
      .where(eq(backofficeUsers.id, user.id));
    await this.throttleService.clear(throttleKey, email);

    const tokens = await this.tokenService.issueTokens({ id: user.id, email: user.email, role: user.role });
    await this.auditService.logRead({ actorId: user.id, tenantId: null, action: 'auth.login.success', ip, userAgent });
    this.logger.log({ action: 'auth.login.success', actorId: user.id, ip, userAgent }, 'Back-office login succeeded');

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
      mustChangePassword: user.mustChangePassword,
      profile: this.buildProfile(user),
    };
  }

  async refresh(dto: BackOfficeRefreshDto): Promise<BackOfficeSessionResponseDto> {
    const { sub } = await this.tokenService.verifyRefreshToken(dto.refreshToken);

    const [user] = await this.db
      .select()
      .from(backofficeUsers)
      .where(and(eq(backofficeUsers.id, sub), eq(backofficeUsers.isActive, true), isNull(backofficeUsers.deletedAt)))
      .limit(1);

    if (!user) {
      // Same generic message as an unusable token: a deactivated/soft-deleted account
      // cannot refresh, and the caller does not get to learn which of those it was.
      throw new UnauthorizedException('Invalid refresh token');
    }

    const tokens = await this.tokenService.issueTokens({ id: user.id, email: user.email, role: user.role });
    // Without this, a stolen refresh token leaves no trail at all: it can be exchanged for a
    // fresh access token every day for the refresh lifetime with nothing in the audit table.
    await this.auditService.logRead({ actorId: user.id, tenantId: null, action: 'auth.token.refreshed' });

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
      mustChangePassword: user.mustChangePassword,
      profile: this.buildProfile(user),
    };
  }

  /**
   * Tokens are stateless in this story: there is no denylist, so "logout" is a
   * client-side token discard plus this audit line. Between issuance and expiry,
   * revocation is per-request `is_active` (STORY-028's `BackofficeAuthGuard`
   * re-loads the row on every call) — this call does not itself invalidate anything.
   */
  async logout(staff: BackofficeUserContext, ip: string | null, userAgent: string | null): Promise<void> {
    await this.auditService.logRead({ actorId: staff.id, tenantId: null, action: 'auth.logout', ip, userAgent });
  }

  /**
   * `staff` is the row `BackofficeAuthGuard` already loaded fresh for this request, so
   * this reads no further from the database.
   */
  getProfile(staff: BackofficeUserContext): BackOfficeProfileDto & { mustChangePassword: boolean } {
    return {
      id: staff.id,
      email: staff.email,
      fullName: staff.fullName,
      role: staff.role,
      permissions: permissionsForRole(staff.role),
      mustChangePassword: staff.mustChangePassword,
    };
  }

  /**
   * `must_change_password` is not enforced here or by the guard — a staff member with
   * the flag set must still be able to call this, which is the entire point of the flag.
   */
  async changePassword(
    staff: BackofficeUserContext,
    dto: BackOfficeChangePasswordDto,
    ip: string | null,
    userAgent: string | null,
  ): Promise<void> {
    // BackofficeUserContext deliberately omits passwordHash, so the row is re-read here.
    const [user] = await this.db.select().from(backofficeUsers).where(eq(backofficeUsers.id, staff.id)).limit(1);
    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const currentValid = await verifyBackofficePassword(user.passwordHash, dto.currentPassword);
    if (!currentValid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const isReuse = await verifyBackofficePassword(user.passwordHash, dto.newPassword);
    if (isReuse) {
      throw new BadRequestException('New password must be different from the current password');
    }

    const newHash = await hashBackofficePassword(dto.newPassword);

    await this.db
      .update(backofficeUsers)
      .set({
        passwordHash: newHash,
        passwordUpdatedAt: new Date(),
        mustChangePassword: false,
        failedLoginAttempts: 0,
        lockedUntil: null,
      })
      .where(eq(backofficeUsers.id, user.id));

    await this.auditService.logRead({
      actorId: user.id,
      tenantId: null,
      action: 'auth.password.changed',
      ip,
      userAgent,
    });
  }

  /**
   * Increments the lockout counter for a wrong password on a usable account and, on
   * crossing `BACKOFFICE_LOGIN_MAX_ATTEMPTS`, sets `locked_until`. Returns whether this
   * attempt just triggered the lock, so the caller can return 429 instead of 401 for it.
   * Always records the failure against the per-IP throttle too — that counter is
   * independent of any single account's state.
   */
  private async registerFailedAttempt(userId: string, lockExpired: boolean): Promise<boolean> {
    const maxAttempts = this.configService.get<number>('BACKOFFICE_LOGIN_MAX_ATTEMPTS', 5);
    const lockMinutes = this.configService.get<number>('BACKOFFICE_LOCK_MINUTES', 15);

    // The increment happens **in the database**, not from the row snapshot read ~one Argon2
    // verify (~50ms) earlier. A read-modify-write here is a live vulnerability, not a
    // theoretical one: fire N concurrent wrong-password requests at one email and every one
    // of them reads the same stale counter and writes the same value, so the counter climbs
    // once per *batch* instead of once per *attempt* and the lock threshold is never
    // reached. This lockout is the compensating control for shipping cross-tenant billing
    // access without MFA (ADR-001 § Known gaps), so it has to hold under concurrency.
    // `lockExpired` starts a fresh window at 1 rather than continuing from the count the
    // previous lock left behind — see the call site for why that matters.
    const [updated] = await this.db
      .update(backofficeUsers)
      .set({
        failedLoginAttempts: lockExpired ? 1 : sql`${backofficeUsers.failedLoginAttempts} + 1`,
        ...(lockExpired ? { lockedUntil: null } : {}),
      })
      .where(eq(backofficeUsers.id, userId))
      .returning({ failedLoginAttempts: backofficeUsers.failedLoginAttempts });

    const attempts = updated?.failedLoginAttempts ?? maxAttempts;
    const willLock = attempts >= maxAttempts;

    // `locked_until` is written only when it is actually being set. The previous version
    // wrote `lockedUntil: null` on every non-locking failure, which meant a *failed* attempt
    // could erase an existing lock: with the counter one short of the threshold, two
    // concurrent requests race, the one that locks lands first, and the one that does not
    // overwrites `locked_until` back to null.
    if (willLock) {
      await this.db
        .update(backofficeUsers)
        .set({ lockedUntil: new Date(Date.now() + lockMinutes * 60_000) })
        .where(eq(backofficeUsers.id, userId));
    }

    return willLock;
  }

  /** The single 429 for both throttle counters and the per-account lock. */
  private lockedException(): HttpException {
    return new HttpException(LOCKED_MESSAGE, HttpStatus.TOO_MANY_REQUESTS);
  }

  /**
   * Audit writes on failure paths are deliberately **not awaited**. Awaiting them adds a
   * DB round trip to some failure paths and not others (an unknown email has no row to
   * attribute, so it writes nothing), which is a measurable timing difference between cases
   * the AC requires to be indistinguishable. `logRead` already swallows its own errors, so
   * a floating promise here cannot produce an unhandled rejection.
   */
  private auditFailure(
    actorId: string,
    action: 'auth.login.failure' | 'auth.login.locked',
    ip: string | null,
    userAgent: string | null,
  ): Promise<void> {
    this.logger.warn({ action, actorId, ip, userAgent }, 'Back-office login failed');
    return this.auditService.logRead({ actorId, tenantId: null, action, ip, userAgent });
  }

  private buildProfile(user: BackofficeUser): BackOfficeProfileDto {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      permissions: permissionsForRole(user.role),
    };
  }
}
