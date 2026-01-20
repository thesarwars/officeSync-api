import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsInt, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import {
  ContentUserDto,
  CommentResponseDto,
  NoteResponseDto,
  ContentFileResponseDto,
  ProjectUpdateResponseDto,
} from '../../content/dto/content.dto';

/**
 * Timeline event types
 */
export enum TimelineEventType {
  PROJECT_UPDATE = 'project.update',
  COMMENT = 'project.comment',
  NOTE = 'project.note',
  FILE_UPLOADED = 'project.file',
  TASK_CREATED = 'project.task.created',
}

/**
 * Timeline query params
 */
export class TimelineQueryDto {
  @ApiPropertyOptional({
    description: 'Page number (1-based)',
    minimum: 1,
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Number of items per page',
    minimum: 1,
    maximum: 100,
    default: 10,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;
}

/**
 * Simplified task DTO for timeline
 */
export class TimelineTaskDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  id: string;

  @ApiProperty({ example: 'ENG-123' })
  taskIdentifier: string;

  @ApiProperty({ example: 'Implement authentication' })
  name: string;

  @ApiPropertyOptional({ example: 'medium' })
  priority?: string;

  @ApiPropertyOptional()
  status?: {
    id: string;
    name: string;
    color: string;
  } | null;

  @ApiProperty({ description: 'Task creator', type: ContentUserDto })
  creator: ContentUserDto;

  @ApiProperty({ description: 'Assignees', type: [ContentUserDto] })
  assignees: ContentUserDto[];

  @ApiProperty({ example: '2026-01-15T10:30:00Z' })
  createdAt: Date;
}

/**
 * Timeline event item
 * Polymorphic response that contains different payloads based on event type
 */
export class TimelineEventDto {
  @ApiProperty({ description: 'Unique event ID' })
  id: string;

  @ApiProperty({ enum: TimelineEventType, description: 'Event type' })
  eventType: TimelineEventType;

  @ApiProperty({ description: 'Event timestamp' })
  timestamp: Date;

  @ApiPropertyOptional({ description: 'Comment data', type: CommentResponseDto })
  comment?: CommentResponseDto;

  @ApiPropertyOptional({ description: 'Note data', type: NoteResponseDto })
  note?: NoteResponseDto;

  @ApiPropertyOptional({ description: 'File data', type: ContentFileResponseDto })
  file?: ContentFileResponseDto;

  @ApiPropertyOptional({ description: 'Project update data', type: ProjectUpdateResponseDto })
  update?: ProjectUpdateResponseDto;

  @ApiPropertyOptional({ description: 'Task creation data', type: TimelineTaskDto })
  task?: TimelineTaskDto;
}

/**
 * Paginated timeline response
 */
export class TimelineResponseDto {
  @ApiProperty({ description: 'Timeline events', type: [TimelineEventDto] })
  events: TimelineEventDto[];

  @ApiProperty({
    description: 'Pagination metadata',
    example: {
      page: 1,
      limit: 20,
      total: 150,
      totalPages: 8,
      hasNextPage: true,
      hasPreviousPage: false,
    },
  })
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}
