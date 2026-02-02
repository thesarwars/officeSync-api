import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, IsEnum, IsDateString } from 'class-validator';

/**
 * Reminder type enum
 */
export enum ReminderType {
  EMAIL_FOLLOWUP = 'email_followup',
  GENERAL = 'general',
}

/**
 * Reminder target type enum
 */
export enum ReminderTargetType {
  CONVERSATION = 'conversation',
  MESSAGE = 'message',
}

/**
 * Reminder status enum
 */
export enum ReminderStatus {
  SCHEDULED = 'scheduled',
  SKIPPED = 'skipped',
  COMPLETED = 'completed',
  CANCELED = 'canceled',
}

/**
 * Create follow-up reminder DTO
 */
export class CreateFollowUpReminderDto {
  @ApiProperty({
    description: 'Target type (conversation or message)',
    enum: ReminderTargetType,
  })
  @IsEnum(ReminderTargetType)
  targetType: ReminderTargetType;

  @ApiProperty({
    description: 'Target ID (conversationId or messageId)',
  })
  @IsString()
  targetId: string;

  @ApiProperty({
    description: 'Reminder time relative or absolute',
    example: '+3 days',
    examples: ['+3 days', '+1 week', '+2 hours', '2025-12-15T10:00:00Z'],
  })
  @IsString()
  reminderAfter: string;

  @ApiPropertyOptional({
    description: 'Optional title for the reminder',
  })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({
    description: 'Optional notes for the reminder',
  })
  @IsOptional()
  @IsString()
  note?: string;
}

/**
 * Create general reminder DTO
 */
export class CreateGeneralReminderDto {
  @ApiProperty({
    description: 'Reminder trigger datetime (ISO 8601)',
    example: '2025-12-15T10:00:00Z',
  })
  @IsDateString()
  triggerAt: string;

  @ApiProperty({
    description: 'Reminder title',
  })
  @IsString()
  title: string;

  @ApiPropertyOptional({
    description: 'Optional notes for the reminder',
  })
  @IsOptional()
  @IsString()
  note?: string;
}

/**
 * Reminder response DTO
 */
export class ReminderDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  tenantId: string;

  @ApiProperty()
  userId: string;

  @ApiProperty({ enum: ReminderType })
  type: ReminderType;

  @ApiPropertyOptional({ enum: ReminderTargetType })
  targetType?: ReminderTargetType;

  @ApiPropertyOptional()
  targetId?: string;

  @ApiProperty()
  triggerAt: Date;

  @ApiPropertyOptional()
  ruleText?: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  note: string;

  @ApiPropertyOptional()
  conversationId?: string;

  @ApiProperty({ enum: ReminderStatus })
  status: ReminderStatus;

  @ApiPropertyOptional()
  statusChangedAt?: Date;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/**
 * Set follow-up on existing email DTO
 */
export class SetFollowUpOnEmailDto {
  @ApiProperty({
    description: 'Message ID to track',
  })
  @IsString()
  messageId: string;

  @ApiProperty({
    description: 'Reminder time',
    example: '+3 days',
  })
  @IsString()
  reminderAfter: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}

/**
 * Update reminder DTO
 */
export class UpdateReminderDto {
  @ApiPropertyOptional({
    description: 'Updated trigger datetime (ISO 8601)',
    example: '2025-12-15T10:00:00Z',
  })
  @IsOptional()
  @IsDateString()
  triggerAt?: string;

  @ApiPropertyOptional({
    description: 'Updated title',
  })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({
    description: 'Updated notes',
  })
  @IsOptional()
  @IsString()
  note?: string;
}

/**
 * Get reminders query params
 */
export class GetRemindersQueryDto {
  @ApiPropertyOptional({
    description: 'Filter by status',
    enum: ReminderStatus,
  })
  @IsOptional()
  @IsEnum(ReminderStatus)
  status?: ReminderStatus;

  @ApiPropertyOptional({
    description: 'Filter by type',
    enum: ReminderType,
  })
  @IsOptional()
  @IsEnum(ReminderType)
  type?: ReminderType;
}

/**
 * Status transition DTO (for complete/skip actions)
 */
export class ReminderStatusActionDto {
  @ApiPropertyOptional({
    description: 'Optional note to add when changing status',
  })
  @IsOptional()
  @IsString()
  note?: string;
}
