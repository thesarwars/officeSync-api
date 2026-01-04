import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsEnum, IsUUID, IsObject, IsOptional } from 'class-validator';

/**
 * Entity type enum for activities
 */
export enum ActivityEntityType {
  PROJECT = 'project',
  TASK = 'task',
}

/**
 * DTO for creating a new activity
 */
export class CreateActivityDto {
  @ApiProperty({ description: 'Entity type (project or task)', enum: ActivityEntityType })
  @IsEnum(ActivityEntityType)
  entityType: ActivityEntityType;

  @ApiProperty({ description: 'Entity UUID' })
  @IsUUID()
  entityId: string;

  @ApiProperty({ description: 'Action performed (e.g., "created", "updated", "status_changed")' })
  @IsString()
  action: string;

  @ApiPropertyOptional({ description: 'Additional payload data' })
  @IsOptional()
  @IsObject()
  payload?: Record<string, any>;
}

/**
 * Nested DTO for user reference in activity
 */
export class ActivityUserDto {
  @ApiProperty({ description: 'User UUID' })
  id: string;

  @ApiProperty({ description: 'User display name' })
  displayName: string;

  @ApiProperty({ description: 'User email' })
  email: string;

  @ApiPropertyOptional({ description: 'User avatar URL' })
  avatarUrl?: string | null;

  @ApiProperty({ description: 'User role' })
  role: string;
}

/**
 * Response DTO for activity data with related objects
 */
export class ActivityResponseDto {
  @ApiProperty({ description: 'Activity UUID' })
  id: string;

  @ApiProperty({ description: 'Entity type', enum: ActivityEntityType })
  entityType: 'project' | 'task' | 'note';

  @ApiProperty({ description: 'Entity UUID' })
  entityId: string;

  @ApiProperty({ description: 'Action performed' })
  action: string;

  @ApiProperty({ description: 'Actor user', type: ActivityUserDto })
  actor: ActivityUserDto;

  @ApiPropertyOptional({ description: 'Additional payload data' })
  payload?: Record<string, any> | null;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;
}
