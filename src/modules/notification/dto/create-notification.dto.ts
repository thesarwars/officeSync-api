import { IsNotEmpty, IsUUID, IsString, IsObject, IsOptional, IsEnum } from 'class-validator';
import { NotificationType } from '../enums/notification-type.enum';

/**
 * Create Notification DTO
 * Used for creating new notifications
 */
export class CreateNotificationDto {
  @IsNotEmpty()
  @IsUUID()
  userId: string;

  @IsNotEmpty()
  @IsUUID()
  tenantId: string;

  @IsNotEmpty()
  @IsEnum(NotificationType)
  type: NotificationType;

  @IsNotEmpty()
  @IsObject()
  payload: Record<string, any>;
}

/**
 * Internal Notification DTO
 * Used internally by services to create notifications
 * Tenant ID is derived from context
 */
export class InternalCreateNotificationDto {
  @IsNotEmpty()
  @IsUUID()
  userId: string;

  @IsNotEmpty()
  @IsEnum(NotificationType)
  type: NotificationType;

  @IsNotEmpty()
  @IsObject()
  payload: Record<string, any>;
}
