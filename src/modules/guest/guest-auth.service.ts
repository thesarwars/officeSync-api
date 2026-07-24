import { Injectable, Inject, UnauthorizedException } from '@nestjs/common';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { createHash } from 'crypto';
import { Logger } from 'nestjs-pino';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { CryptoUtil } from '../../common/utils/crypto.util';
import { UserService } from '../user/user.service';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';
import { MailerService } from '../mailer/mailer.service';
import { AuthService } from '../auth/auth.service';
import type { LoginSuccessResponseDto } from '../auth/dto/auth.dto';
import { guestAuthTokens } from './schema/guest.schema';
import { GUEST_AUTH_CONFIG } from './guest.constants';

/**
 * GuestAuthService (EPIC-02, STORY-014)
 *
 * Passwordless magic-link login for guests, alongside the untouched MSAL flow.
 * The single owner of `guest_auth_tokens`. Reuses the invite token mechanics:
 * a random token is emailed, only its SHA-256 hash is stored, and it is
 * single-use and short-TTL.
 */
@Injectable()
export class GuestAuthService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly userService: UserService,
    private readonly workspaceMemberService: WorkspaceMemberService,
    private readonly mailerService: MailerService,
    private readonly authService: AuthService,
    private readonly logger: Logger,
  ) {}

  private hash(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  /**
   * Issue a magic link if the email belongs to an active guest — otherwise do
   * nothing. Always resolves without error and without revealing whether the
   * email exists (no user enumeration). Rate-limited per user.
   */
  async requestLink(email: string): Promise<void> {
    const user = await this.userService.findByEmail(email);
    if (!user) {
      this.logger.log(`Guest link requested for unknown email (no-op)`);
      return;
    }

    const guestMemberships = (await this.workspaceMemberService.listForUser(user.id)).filter(
      (m) => m.role === 'guest' && m.status === 'active',
    );
    if (guestMemberships.length === 0) {
      this.logger.log(`Guest link requested for a non-guest user ${user.id} (no-op)`);
      return;
    }

    // Rate-limit: cap how many links a single user can request within the window.
    const windowStart = new Date(Date.now() - GUEST_AUTH_CONFIG.REQUEST_RATE_LIMIT_WINDOW_MINUTES * 60_000);
    const [{ count }] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(guestAuthTokens)
      .where(and(eq(guestAuthTokens.userId, user.id), gt(guestAuthTokens.createdAt, windowStart)));
    if (count >= GUEST_AUTH_CONFIG.REQUEST_RATE_LIMIT_MAX) {
      this.logger.warn(`Guest link rate limit hit for user ${user.id} (no-op)`);
      return;
    }

    // Land the guest in their last-active guest workspace, else the first.
    const target = guestMemberships.find((m) => m.tenantId === user.lastActiveWorkspaceId) ?? guestMemberships[0];

    const rawToken = CryptoUtil.generateRandomToken(GUEST_AUTH_CONFIG.TOKEN_BYTES);
    const expiresAt = new Date(Date.now() + GUEST_AUTH_CONFIG.TOKEN_TTL_MINUTES * 60_000);

    await this.db.insert(guestAuthTokens).values({
      userId: user.id,
      tenantId: target.tenantId,
      tokenHash: this.hash(rawToken),
      expiresAt,
    });

    await this.mailerService.sendGuestMagicLinkEmail(email, rawToken, expiresAt);
    this.logger.log(`Guest magic link issued for user ${user.id} in tenant ${target.tenantId}`);
  }

  /**
   * Verify a magic-link token and mint a session scoped to the guest's
   * workspace. Single-use: the row is consumed atomically, so a replay fails.
   */
  async verify(rawToken: string): Promise<LoginSuccessResponseDto> {
    const tokenHash = this.hash(rawToken);

    const { userId, tenantId } = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(guestAuthTokens)
        .where(
          and(
            eq(guestAuthTokens.tokenHash, tokenHash),
            isNull(guestAuthTokens.consumedAt),
            gt(guestAuthTokens.expiresAt, new Date()),
          ),
        )
        .limit(1);

      if (!row) {
        throw new UnauthorizedException('This sign-in link is invalid or has expired');
      }

      // Consume it, guarding against a concurrent second use (only one update wins).
      const consumed = await tx
        .update(guestAuthTokens)
        .set({ consumedAt: new Date() })
        .where(and(eq(guestAuthTokens.id, row.id), isNull(guestAuthTokens.consumedAt)))
        .returning({ id: guestAuthTokens.id });

      if (consumed.length === 0) {
        throw new UnauthorizedException('This sign-in link has already been used');
      }

      return { userId: row.userId, tenantId: row.tenantId };
    });

    // The membership must still be an active *guest* — a revoked guest cannot sign
    // in, and a magic link must never mint a non-guest session if the role changed.
    const role = await this.workspaceMemberService.getRole(userId, tenantId);
    if (role !== 'guest') {
      throw new UnauthorizedException('Your guest access to this workspace is no longer available');
    }

    const user = await this.authService.validateUser(userId);
    if (!user) {
      throw new UnauthorizedException('Account not found');
    }

    const active = { tenantId, role };
    const tokens = this.authService.generateTokens(user, active);
    const profile = await this.authService.getUserProfile(user.id);
    profile.tenantId = active.tenantId;
    profile.role = active.role;

    this.logger.log(`Guest ${user.id} signed in via magic link to tenant ${tenantId}`);

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
      user: profile,
      needsOnboarding: false,
      isNewUser: false,
      nextPageUrl: '/',
      action: 'login',
    };
  }
}
