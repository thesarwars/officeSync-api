import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, IsEnum, IsArray } from 'class-validator';

/**
 * Integration type enum
 */
export enum IntegrationType {
  MS_OUTLOOK = 'ms_outlook',
}

/**
 * Integration status enum
 */
export enum IntegrationStatus {
  CONNECTED = 'connected',
  REVOKED = 'revoked',
}

/**
 * Create integration request DTO
 */
export class CreateIntegrationDto {
  @ApiProperty({
    description: 'Integration type',
    enum: IntegrationType,
  })
  @IsEnum(IntegrationType)
  type: IntegrationType;

  @ApiProperty({
    description: 'Required scopes for the integration',
    example: ['Mail.Read', 'Mail.Send', 'Calendars.ReadWrite'],
  })
  @IsArray()
  @IsString({ each: true })
  scopes: string[];
}

/**
 * Integration response DTO
 */
export class IntegrationDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  userId: string;

  @ApiProperty({ enum: IntegrationType })
  type: IntegrationType;

  @ApiProperty({ enum: IntegrationStatus })
  status: IntegrationStatus;

  @ApiProperty({ type: [String] })
  scopes: string[];

  @ApiProperty({ nullable: true })
  lastSyncAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/**
 * Integration status response DTO
 */
export class IntegrationStatusDto {
  @ApiProperty()
  connected: boolean;

  @ApiProperty({ nullable: true })
  lastSyncAt: Date | null;

  @ApiProperty({ nullable: true })
  error: string | null;

  @ApiProperty()
  scopes: string[];
}

/**
 * Microsoft Graph subscription DTO
 */
export class GraphSubscriptionDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  userId: string;

  @ApiProperty({
    description: 'Graph API resource being monitored',
    example: '/me/mailFolders/inbox/messages',
  })
  resource: string;

  @ApiProperty()
  subscriptionId: string;

  @ApiProperty()
  clientState: string;

  @ApiProperty()
  expiresAt: Date;

  @ApiProperty({ enum: ['active', 'expired'] })
  status: string;

  @ApiProperty()
  createdAt: Date;
}

/**
 * Create Graph subscription request DTO
 */
export class CreateGraphSubscriptionDto {
  @ApiProperty({
    description: 'Graph API resource to monitor',
    example: '/me/mailFolders/inbox/messages',
  })
  @IsString()
  resource: string;

  @ApiProperty({
    description: 'Webhook URL for notifications',
    example: 'https://yourdomain.com/integrations/outlook/webhook',
  })
  @IsString()
  notificationUrl: string;

  @ApiPropertyOptional({
    description: 'Subscription expiration in minutes (max 4230 for mail)',
    default: 4230,
  })
  @IsOptional()
  expirationMinutes?: number;
}

/**
 * Microsoft Graph webhook notification DTO
 */
export class GraphWebhookNotificationDto {
  @ApiProperty({ type: [Object] })
  value: GraphNotificationItem[];
}

/**
 * Individual Graph notification item
 */
export interface GraphNotificationItem {
  subscriptionId: string;
  clientState: string;
  changeType: string;
  resource: string;
  resourceData: {
    '@odata.type': string;
    '@odata.id': string;
    id?: string;
    [key: string]: any;
  };
  subscriptionExpirationDateTime: string;
  // tenantId: string;
}

/**
 * Outlook integration initiate response
 */
export class OutlookIntegrationResponseDto {
  @ApiProperty({
    description: 'Microsoft OAuth2 authorization URL with required scopes',
  })
  authUrl: string;

  @ApiProperty({
    description: 'State parameter for CSRF protection',
  })
  state: string;

  @ApiProperty({
    description: 'Required scopes for this integration',
  })
  scopes: string[];
}

/**
 * Integration callback query parameters
 */
export class IntegrationCallbackQueryDto {
  @ApiProperty()
  @IsString()
  code: string;

  @ApiProperty()
  @IsString()
  state: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  error?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  error_description?: string;
}
