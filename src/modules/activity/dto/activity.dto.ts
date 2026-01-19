import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsEnum,
  IsUUID,
  IsObject,
  IsOptional,
  IsInt,
  Min,
  Max,
  IsArray,
  IsDateString,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';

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
 * DTO for querying activities with filters
 */
export class ActivityFilterDto {
  @ApiPropertyOptional({ description: 'Page number (1-based)', example: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ description: 'Items per page', example: 15, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 15;

  @ApiPropertyOptional({
    description: 'Filter by action types (e.g. "created", "updated", "status_changed", "task_created", etc.)',
    type: [String],
    example: [''],
  })
  @IsOptional()
  @Transform(({ value }) => (Array.isArray(value) ? value : value ? [value] : undefined))
  @IsArray()
  @IsString({ each: true })
  actionTypes?: string[];

  @ApiPropertyOptional({ description: 'Filter by actor user ID (UUID)' })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ description: 'Filter activities from this date (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @ApiPropertyOptional({ description: 'Filter activities until this date (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  toDate?: string;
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

/**
 * Pagination metadata
 */
export class PaginationMetaDto {
  @ApiProperty({ description: 'Current page number' })
  page: number;

  @ApiProperty({ description: 'Items per page' })
  limit: number;

  @ApiProperty({ description: 'Total number of items' })
  total: number;

  @ApiProperty({ description: 'Total number of pages' })
  totalPages: number;

  @ApiProperty({ description: 'Whether there is a next page' })
  hasNext: boolean;

  @ApiProperty({ description: 'Whether there is a previous page' })
  hasPrev: boolean;
}

/**
 * Paginated response for activities
 */
export class ActivityPageResponseDto {
  @ApiProperty({ description: 'Activity items', type: [ActivityResponseDto] })
  data: ActivityResponseDto[];

  @ApiProperty({ description: 'Pagination metadata', type: PaginationMetaDto })
  meta: PaginationMetaDto;
}
