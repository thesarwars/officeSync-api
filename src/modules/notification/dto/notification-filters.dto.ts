import { IsOptional, IsEnum, IsBoolean, IsDateString } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationDto } from '../../../common/dto/pagination.dto';
import { NotificationType } from '../enums/notification-type.enum';

/**
 * Notification Filters DTO
 * Used for filtering and paginating notifications
 */
export class NotificationFiltersDto extends PaginationDto {
  @ApiPropertyOptional({
    description: 'Filter by read/unread status',
    type: Boolean,
  })
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => value === 'true' || value === true)
  isRead?: boolean;

  @ApiPropertyOptional({
    description: 'Filter by notification type',
    enum: NotificationType,
  })
  @IsOptional()
  @IsEnum(NotificationType)
  type?: NotificationType;

  @ApiPropertyOptional({
    description: 'Filter by date from (ISO 8601)',
    type: String,
  })
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiPropertyOptional({
    description: 'Filter by date to (ISO 8601)',
    type: String,
  })
  @IsOptional()
  @IsDateString()
  dateTo?: string;
}

/**
 * Mark Notifications as Read DTO
 */
export class MarkNotificationsReadDto {
  @IsOptional()
  notificationIds?: string[];
}
