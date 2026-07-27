import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  Inject,
  Logger,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ConfidentialClientApplication, AuthorizationUrlRequest, AuthorizationCodeRequest } from '@azure/msal-node';
import { Client, ResponseType } from '@microsoft/microsoft-graph-client';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT, type Database } from '../../core/db';
import { CryptoUtil } from '../../common/utils/crypto.util';
import { windowsTimezoneToIana } from '../../common/utils/windows-tz-to-iana';
import { users } from '../../schema';
import { UserService } from '../user/user.service';
import { TenantService } from '../tenant/tenant.service';
import { InviteService } from '../invite/invite.service';
import { TeamService } from '../team/team.service';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';
import type { WorkspaceRole } from '../workspace/dto/workspace-member.dto';
import { UserRole } from '../user/dto/user.dto';
import { TeamMemberRole } from '../team/dto/team.dto';
import {
  UserPayload,
  AuthResponseDto,
  TokensResponseDto,
  LoginSuccessResponseDto,
  UserProfileDto,
  MicrosoftUserProfile,
} from './dto/auth.dto';
import type { AuthenticationResult, Configuration } from '@azure/msal-node';
import { TokenService } from '../token/token.service';
import { StorageService } from '../file/storage.service';
import { EntitlementsService } from '../billing/entitlements.service';

/**
 * State data structure for OAuth flow
 */
interface StateData {
  action: 'signup' | 'login' | 'invitation';
  token: string;
  timestamp: number;
  redirectTo?: string | null;
  metadata?: {
    inviteToken?: string;
    tenantId?: string;
    tenantRole?: string;
    teamId?: string | null;
    teamRole?: string | null;
  } | null;
}

/**
 * AuthService
 * Handles Microsoft OAuth2 authentication, JWT tokens, and user management
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly msalConfig: Configuration;
  private readonly redirectUri: string;
  /** Signs the OAuth `state` so the public callback can trust what it carries. */
  private readonly stateSecret: string;
  private readonly scopes = ['openid', 'profile', 'email', 'offline_access', 'User.Read'];

  constructor(
    @Inject(DRIZZLE_CLIENT) private db: Database,
    private configService: ConfigService,
    private jwtService: JwtService,
    private userService: UserService,
    private tokenService: TokenService,
    private tenantService: TenantService,
    private inviteService: InviteService,
    private teamService: TeamService,
    private storageService: StorageService,
    private workspaceMemberService: WorkspaceMemberService,
    private entitlements: EntitlementsService,
  ) {
    // Initialize MSAL client
    this.redirectUri = this.configService.get<string>('MS_REDIRECT_URI')!;
    this.stateSecret = this.configService.getOrThrow<string>('TOKEN_ENCRYPTION_SECRET');

    const tenantId = this.configService.get<string>('MS_TENANT_ID') ?? 'common';
    const authority =
      tenantId === 'common'
        ? 'https://login.microsoftonline.com/common'
        : `https://login.microsoftonline.com/${tenantId}`;

    this.msalConfig = {
      auth: {
        clientId: this.configService.get<string>('MS_CLIENT_ID')!,
        authority,
        clientSecret: this.configService.get<string>('MS_CLIENT_SECRET')!,
      },
    };
  }

  /**
   * Build a fresh MSAL client for a single call.
   *
   * The login callback serializes the client's token cache after exchanging the
   * auth code. On a process-shared client two concurrent logins accumulate both
   * accounts in that one cache, so each user's row would be written a cache
   * containing the other's tokens.
   */
  private buildMsalClient(): ConfidentialClientApplication {
    return new ConfidentialClientApplication(this.msalConfig);
  }

  /**
   * Initiates Microsoft OAuth2 authentication flow.
   * Unified entry point for signup, login, and invitation scenarios:
   *   - Generates state payload with action and metadata
   *   - Defines minimal scopes for profile access
   *   - Builds authorization URL request
   *   - Returns URL and state for client redirection
   *
   * @param action - Authentication context ('signup', 'login', or 'invitation')
   * @param metadata - Optional invitation/tenant/team details
   * @returns Authorization response containing URL, state token, and action
   */
  async initiateAuth(
    action: 'signup' | 'login' | 'invitation' = 'login',
    metadata?: {
      inviteToken?: string;
      tenantId?: string;
      tenantRole?: string;
      teamId?: string | null;
      teamRole?: string | null;
    },
    redirectTo?: string | null,
  ): Promise<AuthResponseDto> {
    const state = CryptoUtil.generateRandomToken();
    const stateData: StateData = {
      action,
      token: state,
      timestamp: Date.now(),
      redirectTo: redirectTo || null,
      metadata: metadata || null,
    };

    // Build authorization URL request
    // Sign the payload. The callback is public and reads the invitation
    // metadata — tenantId and tenantRole among it — straight out of this blob,
    // so an unsigned state lets a caller pick which workspace to join, and as
    // what.
    const statePayload = Buffer.from(JSON.stringify(stateData)).toString('base64');

    const authUrlRequest: AuthorizationUrlRequest = {
      scopes: this.scopes,
      redirectUri: this.redirectUri,
      state: `${statePayload}.${CryptoUtil.hmac(statePayload, this.stateSecret)}`,
      prompt: 'select_account',
    };

    try {
      // Generate authorization URL for client redirection
      const authUrl = await this.buildMsalClient().getAuthCodeUrl(authUrlRequest);

      return {
        authUrl,
        state,
        action,
      };
    } catch (error) {
      this.logger.error('Failed to generate auth URL', error);
      throw new BadRequestException('Failed to initiate authentication');
    }
  }

  /**
   * Handles the OAuth2 authorization code callback.
   * Unified flow for signup, login, and invitation acceptance:
   *   - Validates state and expiry
   *   - Exchanges authorization code for Microsoft tokens
   *   - Retrieves user profile from Microsoft Graph
   *   - Resolves or creates local user record
   *   - Stores tokens and syncs avatar
   *   - Determines onboarding status
   *   - Issues application JWT tokens
   *
   * @param code - Authorization code returned by Microsoft identity platform
   * @param state - Encoded state parameter containing action and metadata
   * @returns Login success response with JWT tokens and user profile
   */
  async handleCallback(code: string, state: string): Promise<LoginSuccessResponseDto> {
    // Decode and validate state payload
    let stateData: StateData;
    try {
      // Decode URL encoding (%3d → =, etc.)
      const decodedState = decodeURIComponent(state);

      // Split on the last '.': base64 never contains one, so everything before
      // it is the payload and everything after it the tag.
      const separator = decodedState.lastIndexOf('.');
      if (separator === -1) {
        throw new BadRequestException('Invalid state parameter');
      }

      const statePayload = decodedState.slice(0, separator);
      const signature = decodedState.slice(separator + 1);

      // Verify before parsing — nothing in the payload is trustworthy until the
      // signature checks out.
      if (!CryptoUtil.verifyHmac(statePayload, signature, this.stateSecret)) {
        this.logger.warn('Rejected auth callback with an invalid state signature');
        throw new BadRequestException('Invalid state parameter');
      }

      stateData = JSON.parse(Buffer.from(statePayload, 'base64').toString()) as StateData;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Invalid state parameter');
    }

    // Enforce 10‑minute state expiry
    const stateAge = Date.now() - stateData.timestamp;
    if (stateAge > 10 * 60 * 1000) {
      throw new BadRequestException('State expired. Please try again.');
    }

    // Build token request to exchange authorization code
    const tokenRequest: AuthorizationCodeRequest = {
      code,
      scopes: this.scopes,
      redirectUri: this.redirectUri,
    };

    try {
      // Exchange authorization code for tokens on a client owned by this call
      const client = this.buildMsalClient();
      const tokenResponse: AuthenticationResult = await client.acquireTokenByCode(tokenRequest);
      if (!tokenResponse) {
        throw new UnauthorizedException('Failed to acquire tokens');
      }

      // Get the serialized token cache from MSAL
      const serializedTokenCache = client.getTokenCache().serialize();

      this.logger.debug('Successfully acquired tokens from Microsoft');
      this.logger.debug(tokenResponse);
      this.logger.debug('MSAL Token Cache:');
      this.logger.debug(serializedTokenCache);

      // Retrieve user profile from Microsoft Graph
      const graphClient = Client.init({
        authProvider: (done) => {
          done(null, tokenResponse.accessToken);
        },
      });

      const msProfile = (await graphClient
        .api('/me')
        .select('id,displayName,mail,userPrincipalName,givenName,surname,otherMails')
        .get()) as MicrosoftUserProfile;

      // Delegate to invitation flow if applicable
      if (stateData.action === 'invitation') {
        return this.handleInvitationCallback(msProfile, tokenResponse, stateData, serializedTokenCache);
      }

      // Resolve existing user by Microsoft ID or email
      const email = this.extractRealEmail(msProfile);
      let user = await this.userService.findByMsUserId(msProfile.id);
      if (!user) {
        user = await this.userService.findByEmail(email);
      }

      let isNewUser = false;

      if (user) {
        // Existing user: update last seen if tenant is assigned
        if (user.tenantId) {
          await this.userService.updateLastSeen(user.id);
        }
        this.logger.log(`Existing user logged in: ${user.id} (${email})`);
      } else {
        // Detect timezone from Microsoft mailbox settings
        const timezone = await this.fetchMailboxTimezone(graphClient);

        // New user: create without tenant assignment
        user = await this.userService.createFromMsProfile(msProfile, null, undefined, timezone);
        isNewUser = true;
        this.logger.log(`New user created: ${user.id} (${email}), timezone: ${timezone || 'UTC'}`);
      }

      // Persist Microsoft tokens
      if (tokenResponse.account) {
        await this.storeToken(user.id, tokenResponse, serializedTokenCache);
      }

      // Sync avatar from Microsoft Graph
      const avatarUrl = await this.syncUserAvatar(user.id, tokenResponse.accessToken);
      if (avatarUrl) {
        await this.userService.updateAvatarById(user.id, avatarUrl);
      }

      // Issue application JWT tokens scoped to the active workspace (last-active → owned → first).
      const active = await this.resolveActiveContext(user.id, user.lastActiveWorkspaceId);
      const jwtTokens = this.generateTokens(user, active);

      // Determine onboarding requirement
      const hasTenant = Boolean(user.tenantId);
      const isTenantOnboarded =
        user.tenant && typeof user.tenant === 'object' && 'onboarded' in user.tenant
          ? Boolean((user.tenant as { onboarded?: boolean }).onboarded)
          : false;
      const needsOnboarding = !hasTenant || !isTenantOnboarded;

      const userProfile = await this.getUserProfile(user.id);
      // Keep the returned profile's workspace in sync with the token scope, so the client's
      // active-workspace indicator matches what the JWT is actually scoped to.
      if (active) {
        userProfile.tenantId = active.tenantId;
        userProfile.role = active.role;
      }
      const redirectTo = stateData.redirectTo || '/';
      const nextPageUrl = needsOnboarding ? '/onboarding' : redirectTo;

      return {
        accessToken: jwtTokens.accessToken,
        refreshToken: jwtTokens.refreshToken,
        expiresIn: jwtTokens.expiresIn,
        user: userProfile,
        needsOnboarding,
        isNewUser,
        nextPageUrl,
        action: stateData.action,
      };
    } catch (error) {
      this.logger.error('OAuth callback failed');
      this.logger.debug(error);
      // Deliberate rejections — wrong invitee, expired invite, already a member —
      // carry the reason the user needs. Only genuinely unexpected failures
      // collapse into the generic auth error.
      if (error instanceof HttpException) {
        throw error;
      }
      throw new UnauthorizedException('Authentication failed');
    }
  }

  /**
   * Generate JWT access and refresh tokens
   */
  generateTokens(
    user: {
      id: string;
      tenantId: string | null;
      email: string;
      displayName: string;
      role: string;
      msUserId: string | null;
    },
    active?: { tenantId: string | null; role: string },
  ): TokensResponseDto {
    // `active` overrides the workspace baked into the token (from a switch, or the login default
    // resolved from workspace_members). Absent it, fall back to the user's stored tenant/role.
    const payload: UserPayload = {
      id: user.id,
      tenantId: active?.tenantId ?? user.tenantId,
      email: user.email,
      displayName: user.displayName,
      role: active?.role ?? user.role,
      msUserId: user.msUserId,
    };

    const accessToken = this.jwtService.sign(payload, {
      secret: this.configService.get('JWT_SECRET'),
      expiresIn: this.configService.get('JWT_EXPIRES_IN', '24h'),
    });

    const refreshToken = this.jwtService.sign(payload, {
      secret: this.configService.get('JWT_REFRESH_SECRET'),
      expiresIn: this.configService.get('JWT_REFRESH_EXPIRES_IN', '7d'),
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: this.parseExpires(this.configService.get('JWT_EXPIRES_IN', '24h')),
    };
  }

  /**
   * The workspace to bake into a login/refresh token: the user's last-active one,
   * else owned, else first membership. undefined when the user has no membership
   * yet (e.g. pre-onboarding), so the token falls back to their stored values.
   */
  private async resolveActiveContext(
    userId: string,
    lastActiveWorkspaceId: string | null,
  ): Promise<{ tenantId: string; role: string } | undefined> {
    return (await this.workspaceMemberService.resolveActiveWorkspace(userId, lastActiveWorkspaceId)) ?? undefined;
  }

  /**
   * Parse expiration time string into seconds
   * @param value - Expiration time string (e.g., "30s", "2m", "1h", "7d")
   * @returns Expiration time in seconds
   */
  private parseExpires(value: string): number {
    const match = value.match(/^(\d+)([smhd])$/); // supports seconds, minutes, hours, days
    if (!match) return parseInt(value, 10); // fallback if plain number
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

  /**
   * Validate user exists and is active
   */
  async validateUser(userId: string): Promise<
    | {
        id: string;
        tenantId: string | null;
        email: string;
        displayName: string;
        role: string;
        msUserId: string | null;
        lastActiveWorkspaceId: string | null;
      }
    | undefined
  > {
    const user = await this.db.query.users.findFirst({
      where: and(eq(users.id, userId), isNull(users.deletedAt)),
      with: { tenant: true },
    });

    return user;
  }

  /**
   * Get user profile with tenant info
   */
  async getUserProfile(userId: string): Promise<UserProfileDto> {
    const user = await this.db.query.users.findFirst({
      where: eq(users.id, userId),
      with: {
        tenant: {
          columns: {
            id: true,
            name: true,
            status: true,
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const tenant = user.tenant && !Array.isArray(user.tenant) ? user.tenant : null;

    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      role: user.role,
      tenantId: user.tenantId,
      tenant: tenant
        ? {
            id: tenant.id,
            name: tenant.name,
            status: tenant.status as string,
          }
        : null,
      lastSeenAt: user.lastSeenAt,
      createdAt: user.createdAt,
    };
  }

  /**
   * Refresh JWT tokens
   */
  async refreshTokens(refreshToken: string): Promise<TokensResponseDto> {
    let payload: { id: string; tenantId?: string | null };

    try {
      payload = this.jwtService.verify<{ id: string; tenantId?: string | null }>(refreshToken, {
        secret: this.configService.get('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const user = await this.validateUser(payload.id);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    // Keep the session in the workspace this token was issued for. Falling back
    // to last_active_workspace_id would silently relocate a session whenever
    // another tab switched workspace, handing this one the other workspace's
    // data. The fallback still applies when that membership is gone.
    const preferred = payload.tenantId ?? user.lastActiveWorkspaceId;

    return this.generateTokens(user, await this.resolveActiveContext(user.id, preferred));
  }

  /**
   * Processes the callback after a Microsoft invitation is accepted.
   * - Validates invitation metadata
   * - Resolves or creates the user record
   * - Assigns tenant/team membership and roles
   * - Marks invitation as accepted
   * - Stores Microsoft tokens and syncs avatar
   * - Issues application JWT tokens
   *
   * @param msProfile - Microsoft Graph user profile
   * @param tokenResponse - Authentication result containing MS tokens
   * @param stateData - State metadata passed with the invitation
   * @returns Login success response with JWT tokens and user profile
   */
  private async handleInvitationCallback(
    msProfile: MicrosoftUserProfile,
    tokenResponse: AuthenticationResult,
    stateData: StateData,
    serializedTokenCache: string,
  ): Promise<LoginSuccessResponseDto> {
    const metadata = stateData.metadata;
    const email = this.extractRealEmail(msProfile);

    if (!metadata) {
      throw new BadRequestException('Invitation metadata is missing');
    }

    this.logger.log(`Processing invitation acceptance for: ${email}`);

    // Resolve existing user by Microsoft ID or email
    let user = await this.userService.findByMsUserId(msProfile.id);
    if (!user) {
      user = await this.userService.findByEmail(email);
    }

    // Normalize roles from metadata
    const tenantRole = (metadata.tenantRole as UserRole) || UserRole.MEMBER;
    const teamRole = metadata.teamRole as TeamMemberRole | undefined;

    const isNewUser = !user;

    if (!metadata.tenantId) {
      throw new BadRequestException('Invitation is missing a workspace');
    }
    const targetTenantId = metadata.tenantId;

    // Bind the invitation to the identity it was addressed to. The invite link
    // is a bearer token: without this check anyone who obtains one joins the
    // workspace *with the invited role* under any Microsoft account they own.
    if (metadata.inviteToken) {
      const invite = await this.inviteService.findByToken(metadata.inviteToken);
      if (!invite) {
        throw new BadRequestException('Invitation not found');
      }

      const addressedTo = invite.email.trim().toLowerCase();
      const candidates = [msProfile.mail, msProfile.userPrincipalName, ...(msProfile.otherMails ?? [])]
        .filter((value): value is string => !!value)
        .map((value) => value.trim().toLowerCase());

      if (!candidates.includes(addressedTo)) {
        this.logger.warn(`Invitation ${invite.id} addressed to ${addressedTo} was opened by ${email}`);
        throw new ForbiddenException('This invitation was sent to a different email address');
      }
    }

    // Multi-workspace: a user may belong to several workspaces, so only block a
    // re-join of the *target* workspace (checked against workspace_members).
    if (user) {
      const existingMembership = await this.workspaceMemberService.getMembership(user.id, targetTenantId);
      if (existingMembership && existingMembership.status === 'active') {
        throw new BadRequestException('You are already a member of this workspace');
      }
    }

    // Detect timezone from Microsoft mailbox settings. This Graph round-trip
    // happens before the transaction opens — a network call must never hold one.
    let timezone: string | undefined;
    if (isNewUser) {
      const inviteGraphClient = Client.init({
        authProvider: (done) => {
          done(null, tokenResponse.accessToken);
        },
      });
      timezone = await this.fetchMailboxTimezone(inviteGraphClient);
    }

    /**
     * Joining the tenant, joining the team, and consuming the invite are one
     * unit of work. Previously each ran on its own connection and a failure
     * partway left the user half-joined — or, because markAsAccepted's error
     * was swallowed, burned the invite while the membership succeeded.
     */
    user = await this.db.transaction(async (tx) => {
      let member = user;

      if (member) {
        // Assign tenant and role if missing
        if (!member.tenantId) {
          const [updatedUser] = await tx
            .update(users)
            .set({
              tenantId: metadata.tenantId,
              role: tenantRole,
              updatedAt: new Date(),
            })
            .where(eq(users.id, member.id))
            .returning();

          member = updatedUser;
        }
      } else {
        // Create new user bound to tenant and role
        member = await this.userService.createFromMsProfile(
          msProfile,
          metadata.tenantId || null,
          tenantRole,
          timezone,
          tx,
        );
        this.logger.log(`New user created via invitation: ${member.id} (${email}), timezone: ${timezone || 'UTC'}`);
      }

      // Plan seat limit (EPIC-03): a member invite accept consumes a seat — block
      // it when the workspace is at maxUsers. Guests are provisioned via a
      // separate path and are excluded from the seat count.
      await this.entitlements.assertCanCreate(targetTenantId, 'user');

      // Record the workspace membership — the source of truth going forward — and land the
      // invitee in this workspace on their next login.
      await this.workspaceMemberService.addMember(
        targetTenantId,
        member.id,
        tenantRole as WorkspaceRole,
        undefined,
        tx,
      );
      await this.userService.setLastActiveWorkspace(member.id, targetTenantId, tx);

      // Add user to team if specified
      if (metadata.teamId && teamRole) {
        try {
          await this.teamService.addMember(metadata.teamId, metadata.tenantId || '', member.id, teamRole, tx);
          this.logger.log(`Added user ${member.id} to team ${metadata.teamId} with role ${teamRole}`);
        } catch (error) {
          if (!(error instanceof ConflictException)) {
            throw error;
          }
          this.logger.log(`User ${member.id} is already a member of team ${metadata.teamId}`);
        }
      }

      // Mark invitation as accepted
      if (metadata.inviteToken) {
        await this.inviteService.markAsAccepted(metadata.inviteToken, tx);
      }

      return member;
    });

    // Persist Microsoft tokens
    if (tokenResponse.account) {
      await this.storeToken(user.id, tokenResponse, serializedTokenCache);
    }

    // Sync avatar from Microsoft Graph
    const avatarUrl = await this.syncUserAvatar(user.id, tokenResponse.accessToken);
    if (avatarUrl) {
      await this.userService.updateAvatarById(user.id, avatarUrl);
    }

    // Scope the just-issued token and the returned profile to the workspace they just joined,
    // not their stale last-active one (the in-memory user object predates the last-active write).
    const active = await this.resolveActiveContext(user.id, targetTenantId);
    const jwtTokens = this.generateTokens(user, active);

    const userProfile = await this.getUserProfile(user.id);
    if (active) {
      userProfile.tenantId = active.tenantId;
      userProfile.role = active.role;
    }
    const nextPageUrl = stateData.redirectTo || '/';

    return {
      accessToken: jwtTokens.accessToken,
      refreshToken: jwtTokens.refreshToken,
      expiresIn: jwtTokens.expiresIn,
      user: userProfile,
      needsOnboarding: false, // Invitation flow skips onboarding
      isNewUser,
      nextPageUrl,
      action: 'invitation',
    };
  }

  /**
   * Fetches the user's timezone from Microsoft mailbox settings.
   * Falls back to undefined if unavailable (caller defaults to 'UTC').
   */
  private async fetchMailboxTimezone(graphClient: Client): Promise<string | undefined> {
    try {
      const mailboxSettings = await graphClient.api('/me/mailboxSettings/timeZone').get();
      const tz = mailboxSettings?.value;
      if (tz && typeof tz === 'string') {
        // Microsoft returns Windows timezone IDs (e.g. "Eastern Standard Time")
        // Convert to IANA format (e.g. "America/New_York") for frontend compatibility
        const ianaTz = windowsTimezoneToIana(tz);
        this.logger.debug(`Detected mailbox timezone: ${tz} → IANA: ${ianaTz}`);
        return ianaTz;
      }
    } catch (error) {
      this.logger.debug('Could not fetch mailbox timezone, will use UTC as default');
    }
    return undefined;
  }

  /**
   * Resolves a usable email address from a Microsoft Graph user profile.
   * Selection order:
   *   1. `mail` field – primary for work/school accounts
   *   2. First entry in `otherMails` – typically set for personal accounts
   *   3. `userPrincipalName` – fallback, may include #EXT# format for guest users
   *
   * @param msProfile - Microsoft Graph user profile object
   * @returns A valid email address string
   */
  private extractRealEmail(msProfile: MicrosoftUserProfile): string {
    // Use `mail` if present
    if (msProfile.mail) {
      return msProfile.mail;
    }

    // Otherwise, prefer the first entry in `otherMails`
    if (msProfile.otherMails && msProfile.otherMails.length > 0) {
      return msProfile.otherMails[0];
    }

    // Fallback to `userPrincipalName`
    return msProfile.userPrincipalName;
  }

  /**
   * Downloads the user's profile photo from Microsoft Graph, stores it
   * in the configured storage backend (local or S3), and returns a
   * publicly accessible URL served by the `/auth/avatar/:userId` endpoint.
   *
   * @param userId - ID of the user whose avatar is being synced
   * @param accessToken - OAuth access token with Graph API permissions
   * @returns Accessible avatar URL, or null if no photo is available
   */
  private async syncUserAvatar(userId: string, accessToken: string): Promise<string | null> {
    try {
      const graphClient = Client.init({
        authProvider: (done) => {
          done(null, accessToken);
        },
      });

      // Retrieve raw photo bytes from Graph API (must request ArrayBuffer explicitly)
      const photo: ArrayBuffer = await graphClient.api('/me/photo/$value').responseType(ResponseType.ARRAYBUFFER).get();
      const buffer = Buffer.from(photo);

      // Store in the configured storage backend under the 'avatars' bucket
      const key = `${userId}.jpg`;
      await this.storageService.uploadFile(buffer, key, 'avatars', 'image/jpeg');

      // Build a publicly accessible URL served by our own API
      const apiUrl = this.configService.get<string>('API_URL')?.replace(/\/+$/, '') || 'http://localhost:3000';

      return `${apiUrl}/auth/avatar/${userId}`;
    } catch (error) {
      // Log and return null if the user has no photo or request fails
      this.logger.log(`No avatar available for user ${userId}`);
      return null;
    }
  }

  /**
   * Streams the stored avatar image for a given user.
   * Used by the public GET /auth/avatar/:userId endpoint.
   *
   * @param userId - ID of the user whose avatar to retrieve
   * @returns Readable stream of the avatar image, or null if not found
   */
  async getStoredAvatar(userId: string): Promise<NodeJS.ReadableStream | null> {
    const key = `${userId}.jpg`;

    try {
      const exists = await this.storageService.fileExists(key, 'avatars');
      if (!exists) {
        return null;
      }

      return await this.storageService.downloadFile(key, 'avatars');
    } catch (error) {
      this.logger.warn(`Failed to retrieve stored avatar for user ${userId}`);
      return null;
    }
  }

  /**
   * Stores the microsoft token information for a user.
   * @param userId
   * @param tokenResponse
   */
  private async storeToken(
    userId: string,
    tokenResponse: AuthenticationResult,
    serializedTokenCache: string,
    defaultScopes: string[] = this.scopes,
  ): Promise<void> {
    if (tokenResponse.account?.homeAccountId) {
      await this.tokenService.store(
        userId,
        tokenResponse.account.homeAccountId,
        serializedTokenCache,
        tokenResponse.scopes ?? defaultScopes,
        tokenResponse.expiresOn ?? new Date(Date.now() + 3600 * 1000),
      );
    }
  }
}
