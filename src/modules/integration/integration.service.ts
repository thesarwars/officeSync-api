import { Injectable, Inject, BadRequestException, UnauthorizedException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
// import { Logger } from 'nestjs-pino';
import { ConfidentialClientApplication } from '@azure/msal-node';
import type { AuthenticationResult, Configuration } from '@azure/msal-node';
import { Client } from '@microsoft/microsoft-graph-client';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { CryptoUtil } from '../../common/utils/crypto.util';
import { integrations, msSubscriptions, users } from '../../schema';
import {
  IntegrationType,
  IntegrationStatus,
  IntegrationDto,
  IntegrationStatusDto,
  OutlookIntegrationResponseDto,
  CreateGraphSubscriptionDto,
  GraphSubscriptionDto,
  GraphWebhookNotificationDto,
} from './dto/integration.dto';
import { TokenService } from '../token/token.service';
import { EmailWebhookHandler } from './handlers/email-webhook.handler';
import { CalendarWebhookHandler } from './handlers/calendar-webhook.handler';

/**
 * Integration Service
 * Handles Microsoft Graph integrations, token management, and webhooks
 */
@Injectable()
export class IntegrationService {
  private readonly table = 'integrations';
  private readonly logger = new Logger(IntegrationService.name);
  private readonly msalConfig: Configuration;
  private readonly redirectUri: string;
  /** Signs the OAuth `state` so the callback can trust what it carries. */
  private readonly stateSecret: string;
  private readonly outlookScopes: string[];

  constructor(
    @Inject(DRIZZLE_CLIENT) private db: Database,
    private configService: ConfigService,
    private tokenService: TokenService,
    private emailWebhookHandler: EmailWebhookHandler,
    private calendarWebhookHandler: CalendarWebhookHandler,
  ) {
    // Initialize MSAL client for integration
    this.redirectUri = this.configService.get<string>('MS_INTEGRATION_REDIRECT_URI')!;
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

    // Set default scopes for token acquisition for Outlook integration
    this.outlookScopes = this.getRequiredScopes(IntegrationType.MS_OUTLOOK);
  }

  /**
   * Build a fresh MSAL client for a single call.
   *
   * The integration callback serializes the client's token cache after
   * exchanging the auth code; a process-shared client would let two concurrent
   * connect flows persist each other's tokens.
   */
  private buildMsalClient(): ConfidentialClientApplication {
    return new ConfidentialClientApplication(this.msalConfig);
  }

  /**
   * Get all integrations for a user
   */
  async getIntegrations(userId: string, tenantId: string): Promise<IntegrationDto[]> {
    const userIntegrations = await this.db.query.integrations.findMany({
      where: and(eq(integrations.userId, userId), eq(integrations.tenantId, tenantId), isNull(integrations.deletedAt)),
    });

    return userIntegrations.map((integration) => ({
      id: integration.id,
      tenantId: integration.tenantId,
      userId: integration.userId,
      type: integration.type as IntegrationType,
      status: integration.status as IntegrationStatus,
      scopes: integration.scopes,
      lastSyncAt: integration.lastSyncAt,
      createdAt: integration.createdAt,
      updatedAt: integration.updatedAt,
    }));
  }

  /**
   * Initiate Outlook integration
   * Encodes user and tenant info in state for secure callback handling
   */
  async initiateOutlookIntegration(userId: string, tenantId: string): Promise<OutlookIntegrationResponseDto> {
    const randomToken = CryptoUtil.generateRandomToken();

    const type = IntegrationType.MS_OUTLOOK;

    // Encode user and tenant info in state for callback
    const stateData = {
      type,
      userId,
      tenantId,
      token: randomToken,
      timestamp: Date.now(),
    };
    // Sign the payload: the callback is public and reads userId/tenantId
    // straight out of this blob, so an unsigned state lets a caller nominate
    // whose account the tokens get attached to.
    const statePayload = Buffer.from(JSON.stringify(stateData)).toString('base64');
    const state = `${statePayload}.${CryptoUtil.hmac(statePayload, this.stateSecret)}`;

    this.logger.debug(
      `Initiating Outlook Integration with type ${type}, redirect uri: ${this.redirectUri}, and scopes: ${this.outlookScopes.join(', ')}`,
    );

    const authUrl = await this.buildMsalClient().getAuthCodeUrl({
      scopes: this.outlookScopes,
      redirectUri: this.redirectUri,
      state,
      prompt: 'consent', // Force consent screen to show new scopes
    });

    return {
      authUrl,
      state: randomToken, // Return only the token part to client
      scopes: this.outlookScopes,
    };
  }

  /**
   * Get required scopes for integration type
   * Using incremental consent - these are separate from auth scopes
   */
  private getRequiredScopes(type: IntegrationType): string[] {
    switch (type) {
      case IntegrationType.MS_OUTLOOK:
        return [
          // Email scopes
          'Mail.Read',
          'Mail.ReadWrite',
          'Mail.Send',
          // Calendar scopes
          'Calendars.Read',
          'Calendars.ReadWrite',
          // Required for refresh token
          'offline_access',
        ];
      default:
        return [];
    }
  }

  /**
   * Check if user has active Outlook integration
   */
  async hasOutlookIntegration(userId: string): Promise<boolean> {
    const integration = await this.db.query.integrations.findFirst({
      where: and(
        eq(integrations.userId, userId),
        eq(integrations.type, IntegrationType.MS_OUTLOOK),
        eq(integrations.status, IntegrationStatus.CONNECTED),
        isNull(integrations.deletedAt),
      ),
    });

    return !!integration;
  }

  /**
   * Handle integration callback
   * Decodes user and tenant info from state parameter
   */
  async handleIntegrationCallback(code: string, state: string): Promise<IntegrationDto> {
    // Decode state to extract user, tenant, and integration type
    let stateData: { type: IntegrationType; userId: string; tenantId: string; token: string; timestamp: number };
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
        this.logger.warn('Rejected integration callback with an invalid state signature');
        throw new BadRequestException('Invalid state parameter');
      }

      stateData = JSON.parse(Buffer.from(statePayload, 'base64').toString()) as typeof stateData;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Invalid state parameter');
    }

    // Validate state timestamp (10 minutes expiry)
    const stateAge = Date.now() - stateData.timestamp;
    if (stateAge > 10 * 60 * 1000) {
      throw new BadRequestException('State expired. Please try again.');
    }

    const { type: integrationType, userId, tenantId } = stateData;

    try {
      // Exchange code for tokens on a client owned by this call
      const client = this.buildMsalClient();
      const tokenResponse: AuthenticationResult = await client.acquireTokenByCode({
        code,
        scopes: this.outlookScopes,
        redirectUri: this.redirectUri,
      });

      if (!tokenResponse) {
        throw new UnauthorizedException('Failed to acquire tokens');
      }

      // Get the serialized token cache from MSAL
      const serializedTokenCache = client.getTokenCache().serialize();

      // Log token acquisition
      this.logger.debug(`Acquired '${integrationType}' token for user ${userId}`);
      this.logger.debug(tokenResponse);

      // Test the integration by making a Graph API call
      await this.testIntegration(tokenResponse.accessToken, integrationType);

      const status = tokenResponse.accessToken ? IntegrationStatus.CONNECTED : IntegrationStatus.REVOKED;
      const scopes = tokenResponse.scopes || this.outlookScopes;

      // Store integration record
      const [integration] = await this.db
        .insert(integrations)
        .values({
          tenantId,
          userId,
          type: integrationType,
          status,
          scopes,
          lastSyncAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [integrations.userId, integrations.type],
          set: {
            status,
            scopes: this.outlookScopes,
            lastSyncAt: new Date(),
            updatedAt: new Date(),
          },
        })
        .returning();

      // Store Microsoft tokens
      await this.storeToken(userId, tokenResponse, serializedTokenCache, this.outlookScopes);

      // Create default Graph subscriptions for webhooks
      await this.createDefaultSubscriptions(userId, tenantId);

      return {
        id: integration.id,
        userId: integration.userId,
        type: integration.type as IntegrationType,
        status: integration.status as IntegrationStatus,
        scopes: integration.scopes,
        lastSyncAt: integration.lastSyncAt,
        createdAt: integration.createdAt,
        updatedAt: integration.updatedAt,
      };
    } catch (error) {
      this.logger.error('Integration callback failed', error);
      this.logger.debug(error);
      if (error instanceof UnauthorizedException || error instanceof BadRequestException) {
        throw error; // pass through
      }
      throw new BadRequestException('Integration setup failed');
    }
  }

  /**
   * Test integration by making a simple Graph API call
   */
  private async testIntegration(accessToken: string, type: IntegrationType): Promise<void> {
    const graphClient = Client.init({
      authProvider: (done) => {
        done(null, accessToken);
      },
    });

    this.logger.debug(
      `Testing Graph API with access token ${accessToken.substring(0, 20)}... for integration type ${type}`,
    );

    try {
      // Verify token works against Graph by calling /me
      await graphClient.api('/me').get();
    } catch (error) {
      const status = error?.statusCode ?? error?.status ?? 'unknown';
      const body = error?.body ?? error?.responseBody ?? error?.message;
      this.logger.error(`Graph /me check failed with status ${status} and body: ${body}`);
      // Provide actionable error for debugging
      throw new UnauthorizedException(`Graph token validation failed (${status})`);
    }

    if (type === IntegrationType.MS_OUTLOOK) {
      try {
        // Check mail access - catch and log details
        await graphClient.api('/me/messages').select('subject').get();
      } catch (error) {
        const status = error?.statusCode ?? error?.status ?? 'unknown';
        const body = error?.body ?? error?.responseBody ?? error?.message;
        this.logger.error(`Graph mail access test failed with status ${status} and body: ${body}`);
        this.logger.debug(error);
        if (status === 401) {
          throw new UnauthorizedException('Missing/insufficient mail permissions for integration (Mail.Read required)');
        }
        throw new BadRequestException('Mail access test failed');
      }

      try {
        // Check calendar access
        await graphClient.api('/me/calendars').get();
      } catch (error) {
        const status = error?.statusCode ?? error?.status ?? 'unknown';
        const body = error?.body ?? error?.responseBody ?? error?.message;
        this.logger.error(`Graph calendar access test failed with status ${status} and body: ${body}`);
        if (status === 401) {
          throw new UnauthorizedException(
            'Missing/insufficient calendar permissions for integration (Calendars.Read required)',
          );
        }
        throw new BadRequestException('Calendar access test failed');
      }

      this.logger.debug('Graph mail and calendar access tests passed');
    }
  }

  /**
   * Get integration status
   */
  async getIntegrationStatus(userId: string, type: IntegrationType): Promise<IntegrationStatusDto> {
    const integration = await this.db.query.integrations.findFirst({
      where: and(eq(integrations.userId, userId), eq(integrations.type, type), isNull(integrations.deletedAt)),
    });

    if (!integration) {
      return {
        connected: false,
        lastSyncAt: null,
        error: null,
        scopes: [],
      };
    }

    return {
      connected: integration.status === IntegrationStatus.CONNECTED,
      lastSyncAt: integration.lastSyncAt,
      error: integration.status === IntegrationStatus.REVOKED ? 'Integration revoked' : null,
      scopes: integration.scopes,
    };
  }

  /**
   * Disconnect integration
   */
  async disconnectIntegration(userId: string, type: IntegrationType): Promise<void> {
    await this.db
      .update(integrations)
      .set({
        status: IntegrationStatus.REVOKED,
        updatedAt: new Date(),
      })
      .where(and(eq(integrations.userId, userId), eq(integrations.type, type)));
  }

  /**
   * Create Graph API subscription for webhooks
   */
  async createGraphSubscription(
    userId: string,
    subscriptionDto: CreateGraphSubscriptionDto,
  ): Promise<GraphSubscriptionDto> {
    // Get access token for user
    const accessToken = await this.tokenService.getAccessTokenForUser(userId);

    const graphClient = Client.init({
      authProvider: (done) => {
        done(null, accessToken);
      },
    });

    const clientState = CryptoUtil.generateRandomToken();
    const expirationDateTime = new Date();
    expirationDateTime.setMinutes(expirationDateTime.getMinutes() + (subscriptionDto.expirationMinutes || 4230));

    try {
      const subscription = (await graphClient.api('/subscriptions').post({
        changeType: 'created,updated,deleted',
        notificationUrl: subscriptionDto.notificationUrl,
        resource: subscriptionDto.resource,
        expirationDateTime: expirationDateTime.toISOString(),
        clientState,
      })) as { id: string };

      // Store subscription record
      const [msSubscription] = await this.db
        .insert(msSubscriptions)
        .values({
          userId,
          resource: subscriptionDto.resource,
          subscriptionId: subscription.id,
          clientState,
          expiresAt: expirationDateTime,
          status: 'active',
        })
        .returning();

      return {
        id: msSubscription.id,
        userId: msSubscription.userId,
        resource: msSubscription.resource,
        subscriptionId: msSubscription.subscriptionId,
        clientState: msSubscription.clientState,
        expiresAt: msSubscription.expiresAt,
        status: msSubscription.status,
        createdAt: msSubscription.createdAt,
      };
    } catch (error) {
      this.logger.error('Failed to create Graph subscription');
      this.logger.debug(error);
      throw new BadRequestException('Failed to create webhook subscription');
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
    defaultScopes: string[] = [],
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

  /**
   * Create default Graph subscriptions after integration
   * Auto-subscribes to mail and calendar notifications
   */
  async createDefaultSubscriptions(userId: string, tenantId: string): Promise<void> {
    // Use backend URL for webhooks (Microsoft posts directly to backend)
    const backendUrl = this.configService.get<string>('API_URL');
    if (!backendUrl) {
      this.logger.warn('API_URL not configured - skipping webhook subscriptions');
      return;
    }

    const notificationUrl = `${backendUrl}/integrations/outlook/webhook`;

    try {
      // Create email subscription
      await this.createGraphSubscription(userId, {
        resource: '/me/messages',
        notificationUrl,
        expirationMinutes: 4230, // 3 days (max for mail)
      });

      // Create calendar subscription
      await this.createGraphSubscription(userId, {
        resource: '/me/events',
        notificationUrl,
        expirationMinutes: 4230,
      });

      this.logger.log(`Created default Graph subscriptions for user ${userId}`);
    } catch (error) {
      this.logger.error('Failed to create default subscriptions');
      this.logger.debug(error);
      // Don't throw - integration can still work without webhooks
    }
  }

  /**
   * Renew Graph subscription before expiry
   */
  async renewSubscription(subscriptionId: string): Promise<void> {
    try {
      const subscription = await this.db.query.msSubscriptions.findFirst({
        where: eq(msSubscriptions.subscriptionId, subscriptionId),
      });

      if (!subscription) {
        this.logger.warn(`Subscription ${subscriptionId} not found`);
        return;
      }

      const accessToken = await this.tokenService.getAccessTokenForUser(subscription.userId);
      const graphClient = Client.init({
        authProvider: (done) => {
          done(null, accessToken);
        },
      });

      // Extend expiration by 3 days
      const newExpirationDateTime = new Date();
      newExpirationDateTime.setMinutes(newExpirationDateTime.getMinutes() + 4230);

      await graphClient.api(`/subscriptions/${subscriptionId}`).patch({
        expirationDateTime: newExpirationDateTime.toISOString(),
      });

      // Update database
      await this.db
        .update(msSubscriptions)
        .set({
          expiresAt: newExpirationDateTime,
          updatedAt: new Date(),
        })
        .where(eq(msSubscriptions.subscriptionId, subscriptionId));

      this.logger.log(`Renewed subscription ${subscriptionId}`);
    } catch (error) {
      this.logger.error(`Failed to renew subscription ${subscriptionId}`, error);
      throw error;
    }
  }

  /**
   * Validate webhook notification clientState
   */
  async validateWebhookNotification(clientState: string): Promise<{ userId: string; subscriptionId: string } | null> {
    const subscription = await this.db.query.msSubscriptions.findFirst({
      where: and(eq(msSubscriptions.clientState, clientState), eq(msSubscriptions.status, 'active')),
    });

    if (!subscription) {
      this.logger.warn(`Invalid clientState: ${clientState}`);
      return null;
    }

    return {
      userId: subscription.userId,
      subscriptionId: subscription.subscriptionId,
    };
  }

  /**
   * Process webhook notification from Microsoft Graph
   * Routes to appropriate handler based on resource type
   */
  async processWebhookNotification(notification: GraphWebhookNotificationDto): Promise<void> {
    try {
      this.logger.log(`[Webhook] Received notification with ${notification.value?.length || 0} item(s)`);
      this.logger.debug(`[Webhook] Full notification: ${JSON.stringify(notification, null, 2)}`);

      // Notification contains an array of value objects
      if (!notification.value || notification.value.length === 0) {
        this.logger.warn('[Webhook] Notification has no value array');
        return;
      }

      // Process each notification in the batch
      for (const item of notification.value) {
        try {
          this.logger.debug(
            `[Webhook] Processing item: resource=${item.resource}, changeType=${item.changeType}, clientState=${item.clientState}`,
          );

          // Validate client state
          const validation = await this.validateWebhookNotification(item.clientState);
          if (!validation) {
            this.logger.warn(`[Webhook] Invalid clientState: ${item.clientState}, skipping notification`);
            continue;
          }

          const { userId, subscriptionId } = validation;
          this.logger.debug(`[Webhook] Validated: userId=${userId}, subscriptionId=${subscriptionId}`);

          // Get user's tenant ID
          const user = await this.db.query.users.findFirst({
            where: eq(users.id, userId),
            columns: { id: true, tenantId: true },
          });

          if (!user || !user.tenantId) {
            this.logger.warn(`[Webhook] User ${userId} not found or has no tenantId, skipping notification`);
            continue;
          }

          this.logger.log(
            `[Webhook] Processing for user ${userId}: resource=${item.resource}, changeType=${item.changeType}`,
          );

          // Route to appropriate handler based on resource type
          const resourceId = item.resourceData?.id;
          if (!resourceId) {
            this.logger.warn('[Webhook] No resourceData.id in notification item');
            continue;
          }

          this.logger.debug(`[Webhook] Resource ID: ${resourceId}`);

          if (item.resource.includes('/messages')) {
            // Email notification
            this.logger.log(`[Webhook] Routing to EmailWebhookHandler for message ${resourceId}`);
            await this.emailWebhookHandler.handleNewEmail(resourceId, userId, user.tenantId);
            this.logger.log(`[Webhook] EmailWebhookHandler completed for message ${resourceId}`);
          } else if (item.resource.includes('/events')) {
            // Calendar notification
            this.logger.log(`[Webhook] Routing to CalendarWebhookHandler for event ${resourceId}`);
            await this.calendarWebhookHandler.handleCalendarEvent(resourceId, userId, user.tenantId);
            this.logger.log(`[Webhook] CalendarWebhookHandler completed for event ${resourceId}`);
          } else {
            this.logger.warn(`[Webhook] Unknown resource type: ${item.resource}`);
          }
        } catch (error) {
          this.logger.error(`Failed to process notification item: ${error.message}`, error.stack);
          // Continue processing other notifications
        }
      }
    } catch (error) {
      this.logger.error(`Failed to process webhook notification: ${error.message}`, error.stack);
    }
  }
}
