import { Injectable, Inject, UnauthorizedException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT, type Database } from '../../core/db';
import { CryptoUtil } from '../../common/utils/crypto.util';
import { tokens } from '../../schema';
import { ConfidentialClientApplication } from '@azure/msal-node';
import type { AuthenticationResult, Configuration } from '@azure/msal-node';

/**
 * Enum for token providers
 */
export enum TokenProviderType {
  MICROSOFT = 'microsoft',
}

/**
 * TokenService
 * Centralized service for storing and retrieving OAuth tokens.
 */
@Injectable()
export class TokenService {
  private readonly table = tokens;
  private readonly logger = new Logger(TokenService.name);
  private readonly msalConfig: Configuration;
  private readonly encryptionKey: Buffer;

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly configService: ConfigService,
  ) {
    const secret = this.configService.get<string>('TOKEN_ENCRYPTION_SECRET');
    if (!secret) {
      throw new Error('TOKEN_ENCRYPTION_SECRET must be defined in environment');
    }

    this.encryptionKey = CryptoUtil.generateKey(secret);

    // Initialize MSAL Confidential Client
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
   * A process-shared client is unsafe here: getAccessTokenForUser deserializes
   * one user's token cache into the client and serializes it back across await
   * boundaries, so two concurrent callers would read — and persist — each
   * other's tokens. The configuration is identical, so the stored cache format
   * is unchanged.
   */
  private buildMsalClient(): ConfidentialClientApplication {
    return new ConfidentialClientApplication(this.msalConfig);
  }

  private encrypt(data: string): string {
    return CryptoUtil.encrypt(data, this.encryptionKey);
  }

  private decrypt(data: string): string {
    return CryptoUtil.decrypt(data, this.encryptionKey);
  }

  /**
   * Persist MSAL token cache and account metadata for a user.
   */
  async store(
    userId: string,
    homeAccountId: string,
    serializedTokenCache: string,
    scopes: string[],
    expiresAt: Date,
    provider: TokenProviderType = TokenProviderType.MICROSOFT,
  ): Promise<void> {
    // Encrypt the serialized token cache from MSAL
    const tokenCacheEnc = this.encrypt(serializedTokenCache);

    this.logger.debug(`Storing token cache for user ${userId}, provider ${provider}`);
    this.logger.debug(serializedTokenCache);

    await this.db
      .insert(this.table)
      .values({
        userId,
        provider,
        homeAccountId,
        tokenCacheEnc,
        scopes,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [this.table.userId, this.table.provider],
        set: {
          homeAccountId,
          tokenCacheEnc,
          scopes,
          expiresAt,
          updatedAt: new Date(),
        },
      });

    this.logger.debug(`Stored MS token cache for user ${userId}, provider ${provider}`);
  }

  /**
   * Acquire an access token silently for a user.
   */
  async getAccessTokenForUser(
    userId: string,
    provider: TokenProviderType = TokenProviderType.MICROSOFT,
  ): Promise<string> {
    const row = await this.db.query.tokens.findFirst({
      where: and(eq(this.table.userId, userId), eq(this.table.provider, provider), isNull(this.table.deletedAt)),
    });

    if (!row?.tokenCacheEnc || !row?.homeAccountId) {
      throw new UnauthorizedException(`No ${provider} token cache found for user`);
    }

    // Restore MSAL cache into a client owned by this call alone
    const client = this.buildMsalClient();
    const decryptedCache = this.decrypt(row.tokenCacheEnc);
    this.logger.debug(`Restored token cache for user ${userId}`);
    this.logger.debug(decryptedCache);
    client.getTokenCache().deserialize(decryptedCache);

    // Resolve account from cache
    const account = await client.getTokenCache().getAccountByHomeId(row.homeAccountId);
    if (!account) {
      throw new UnauthorizedException(`Account not found in cache for user`);
    }

    const scopes = row.scopes ?? ['User.Read'];

    try {
      const tokenResponse: AuthenticationResult = await client.acquireTokenSilent({
        account,
        scopes,
      });

      if (!tokenResponse?.accessToken) {
        throw new UnauthorizedException(`Failed to acquire ${provider} access token`);
      }

      // Update expiry + cache if MSAL refreshed
      const updatedCacheEnc = this.encrypt(client.getTokenCache().serialize());
      await this.db
        .update(this.table)
        .set({
          expiresAt: tokenResponse.expiresOn ?? row.expiresAt,
          tokenCacheEnc: updatedCacheEnc,
          updatedAt: new Date(),
        })
        .where(and(eq(this.table.userId, userId), eq(this.table.provider, provider)));

      return tokenResponse.accessToken;
    } catch (error: any) {
      this.logger.error(`Silent token acquisition failed: ${error.message}`, error.stack);
      throw new UnauthorizedException(`Failed to acquire ${provider} access token`);
    }
  }

  /**
   * Soft-delete tokens for a user.
   */
  async delete(userId: string, provider: TokenProviderType = TokenProviderType.MICROSOFT): Promise<void> {
    await this.db
      .update(this.table)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(this.table.userId, userId), eq(this.table.provider, provider)));
    this.logger.debug(`Deleted tokens for user ${userId}, provider ${provider}`);
  }
}
