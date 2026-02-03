import { Controller, Get, Post, Delete, Query, Body, HttpCode, HttpStatus, Logger, Res } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { IntegrationService } from './integration.service';
import { Public, CurrentUser, CurrentTenant } from '../../common/decorators';
import type { UserPayload } from '../auth/dto/auth.dto';
import {
  IntegrationType,
  IntegrationDto,
  IntegrationStatusDto,
  OutlookIntegrationResponseDto,
  IntegrationCallbackQueryDto,
  CreateGraphSubscriptionDto,
  GraphSubscriptionDto,
  GraphWebhookNotificationDto,
} from './dto/integration.dto';

/**
 * Integration Controller
 * Handles Microsoft Outlook integrations and webhook management
 *
 * Note: Protected by global JwtAuthGuard and TenantGuard.
 * Webhook and callback endpoints use @Public() decorator as they receive external requests.
 */
@ApiTags('Integrations')
@Controller('integrations')
@ApiBearerAuth()
export class IntegrationController {
  private readonly logger = new Logger(IntegrationController.name);

  constructor(private readonly service: IntegrationService) {}

  /**
   * Get all integrations for the current user
   */
  @Get()
  @ApiOperation({
    summary: 'Get user integrations',
    description: 'Retrieve all integrations for the authenticated user',
  })
  @ApiResponse({
    status: 200,
    description: 'Integrations retrieved successfully',
    type: [IntegrationDto],
  })
  async getIntegrations(
    @CurrentUser() user: UserPayload,
    @CurrentTenant() tenantId: string,
  ): Promise<IntegrationDto[]> {
    return this.service.getIntegrations(user.id, tenantId);
  }

  /**
   * Initiate Outlook integration
   * Requires authentication - user and tenant context passed to service
   */
  @Post('outlook/initiate')
  @ApiOperation({
    summary: 'Initiate Outlook integration',
    description: 'Start the OAuth flow for Outlook mail or calendar integration',
  })
  @ApiResponse({
    status: 200,
    description: 'Integration initiation successful',
    type: OutlookIntegrationResponseDto,
  })
  async initiateOutlookIntegration(
    @CurrentUser() user: UserPayload,
    @CurrentTenant() tenantId: string,
  ): Promise<OutlookIntegrationResponseDto> {
    return this.service.initiateOutlookIntegration(user.id, tenantId);
  }

  /**
   * Handle Outlook integration callback
   * Public endpoint - receives OAuth callback from Microsoft
   */
  @Public()
  @Get('outlook/callback')
  @ApiOperation({
    summary: 'Handle Outlook integration callback',
    description: 'Process the OAuth callback for Outlook integration (public endpoint)',
  })
  @ApiQuery({ name: 'code', description: 'Authorization code from Microsoft' })
  @ApiQuery({ name: 'state', description: 'State parameter with integration info' })
  @ApiResponse({
    status: 200,
    description: 'Integration completed successfully',
    type: IntegrationDto,
  })
  async handleOutlookCallback(@Query() query: IntegrationCallbackQueryDto): Promise<IntegrationDto> {
    const { code, state, error, error_description } = query;

    if (error) {
      throw new Error(`Integration failed: ${error_description || error}`);
    }

    // Extract user info from state parameter
    // The integration service will decode the state and get user/tenant context
    return this.service.handleIntegrationCallback(code, state);
  }

  /**
   * Get integration status
   */
  @Get('outlook/status')
  @ApiOperation({
    summary: 'Get Outlook integration status',
    description: 'Check the status of Outlook integration for the user',
  })
  @ApiQuery({
    name: 'type',
    enum: IntegrationType,
    description: 'Integration type to check',
  })
  @ApiResponse({
    status: 200,
    description: 'Integration status retrieved',
    type: IntegrationStatusDto,
  })
  async getIntegrationStatus(
    @Query('type') type: IntegrationType,
    @CurrentUser() user: UserPayload,
  ): Promise<IntegrationStatusDto> {
    return this.service.getIntegrationStatus(user.id, type);
  }

  /**
   * Disconnect Outlook integration
   */
  @Delete('outlook')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Disconnect Outlook integration',
    description: 'Revoke and disconnect Outlook integration',
  })
  @ApiQuery({
    name: 'type',
    enum: IntegrationType,
    description: 'Integration type to disconnect',
  })
  @ApiResponse({
    status: 204,
    description: 'Integration disconnected successfully',
  })
  async disconnectOutlookIntegration(
    @Query('type') type: IntegrationType,
    @CurrentUser() user: UserPayload,
  ): Promise<void> {
    return this.service.disconnectIntegration(user.id, type);
  }

  /**
   * Create Microsoft Graph webhook subscription
   */
  @Post('outlook/subscribe')
  @ApiOperation({
    summary: 'Create Graph webhook subscription',
    description: 'Set up webhook notifications for Outlook events',
  })
  @ApiResponse({
    status: 201,
    description: 'Webhook subscription created',
    type: GraphSubscriptionDto,
  })
  async createGraphSubscription(
    @Body() subscriptionDto: CreateGraphSubscriptionDto,
    @CurrentUser() user: UserPayload,
  ): Promise<GraphSubscriptionDto> {
    return this.service.createGraphSubscription(user.id, subscriptionDto);
  }

  /**
   * Handle Microsoft Graph webhook notifications
   * Public endpoint - receives webhook calls from Microsoft Graph
   */
  @Public()
  @Post('outlook/webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Webhook endpoint for Graph notifications',
    description: 'Receives webhook notifications from Microsoft Graph (public endpoint)',
  })
  @ApiResponse({
    status: 200,
    description: 'Webhook notification processed',
  })
  async handleWebhook(
    @Res() res: any,
    @Body() notification: GraphWebhookNotificationDto,
    @Query('validationToken') validationToken?: string,
  ): Promise<void> {
    this.logger.log('[Controller] Webhook endpoint hit');

    // Handle webhook validation - Microsoft expects plain text response
    if (validationToken) {
      this.logger.log(`[Controller] Validation request - returning token: ${validationToken}`);
      res.status(HttpStatus.OK).type('text/plain').send(validationToken);
      return;
    }

    this.logger.log('[Controller] Processing webhook notification');
    this.logger.debug(`[Controller] Notification payload: ${JSON.stringify(notification, null, 2)}`);

    // Process notifications asynchronously
    await this.service.processWebhookNotification(notification);

    this.logger.log('[Controller] Webhook notification processing completed');
    res.status(HttpStatus.OK).send();
  }
}
