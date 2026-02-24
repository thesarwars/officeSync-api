import { IsNotEmpty, IsString, IsUUID, IsObject, IsOptional, IsEnum } from 'class-validator';

/**
 * Base WebSocket event DTO
 */
export class WebSocketEventDto {
  @IsNotEmpty()
  @IsString()
  event: string;

  @IsNotEmpty()
  data: any;
}

/**
 * Notification event DTO
 * Sent when a new notification is created
 */
export class NotificationEventDto {
  @IsUUID()
  id: string;

  @IsUUID()
  userId: string;

  @IsString()
  type: string;

  @IsObject()
  payload: Record<string, any>;

  @IsString()
  createdAt: string;
}

/**
 * Presence status enum
 */
export enum PresenceStatus {
  ONLINE = 'online',
  OFFLINE = 'offline',
  AWAY = 'away',
  BUSY = 'busy',
}

/**
 * Presence event DTO
 * Sent when user's presence status changes
 */
export class PresenceEventDto {
  @IsUUID()
  userId: string;

  @IsEnum(PresenceStatus)
  status: PresenceStatus;

  @IsOptional()
  @IsString()
  lastSeen?: string;

  @IsOptional()
  @IsString()
  displayName?: string;

  @IsOptional()
  @IsString()
  avatarUrl?: string;
}

/**
 * Reminder event DTO
 * Sent when a scheduled reminder is triggered
 */
export class ReminderEventDto {
  @IsUUID()
  id: string;

  @IsUUID()
  userId: string;

  @IsString()
  type: string;

  @IsString()
  title: string;

  @IsOptional()
  @IsString()
  note?: string;

  @IsOptional()
  @IsString()
  conversationId?: string;

  @IsOptional()
  @IsString()
  targetType?: string;

  @IsOptional()
  @IsString()
  targetId?: string;

  @IsString()
  status: string;

  @IsString()
  triggerAt: string;

  @IsOptional()
  @IsString()
  createdAt?: string;
}

/**
 * Chat message event DTO
 * Sent when a new chat message is received
 */
export class ChatMessageEventDto {
  @IsUUID()
  id: string;

  @IsUUID()
  chatId: string;

  @IsUUID()
  senderId: string;

  @IsString()
  body: string;

  @IsOptional()
  attachments?: string[];

  @IsString()
  createdAt: string;
}

/**
 * Typing indicator event DTO
 * Sent when a user is typing in a chat
 */
export class TypingEventDto {
  @IsUUID()
  chatId: string;

  @IsUUID()
  userId: string;

  @IsString()
  displayName: string;

  @IsOptional()
  @IsString()
  avatarUrl?: string;
}
