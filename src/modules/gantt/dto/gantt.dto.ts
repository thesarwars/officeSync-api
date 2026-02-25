import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsUUID, IsDateString } from 'class-validator';

/**
 * Nested DTO for user reference in gantt
 */
export class GanttUserDto {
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
 * Nested DTO for label reference in gantt
 */
export class GanttLabelDto {
  @ApiProperty({ description: 'Label UUID' })
  id: string;

  @ApiProperty({ description: 'Label name' })
  name: string;

  @ApiProperty({ description: 'Label color' })
  color: string;

  @ApiPropertyOptional({ description: 'Label icon' })
  icon?: string | null;
}

/**
 * Nested DTO for project reference in gantt
 */
export class GanttProjectDto {
  @ApiProperty({ description: 'Project UUID' })
  id: string;

  @ApiProperty({ description: 'Project name' })
  name: string;

  @ApiProperty({ description: 'Project status name' })
  status: string;

  @ApiProperty({ description: 'Project status color' })
  color: string;

  @ApiPropertyOptional({ description: 'Project start date', example: '2026-01-15' })
  startDate?: string | null;

  @ApiPropertyOptional({ description: 'Project end date', example: '2026-01-20' })
  endDate?: string | null;
}

/**
 * DTO for updating task duration in gantt chart
 */
export class UpdateGanttTaskDurationDto {
  @ApiPropertyOptional({
    description: 'Start time of the task',
    example: '2026-01-15T09:00:00Z',
  })
  @IsDateString()
  @IsNotEmpty()
  startTime?: string;

  @ApiPropertyOptional({
    description: 'End time of the task',
    example: '2026-01-20T17:00:00Z',
  })
  @IsDateString()
  @IsNotEmpty()
  endTime?: string;
}

/**
 * DTO for gantt task response with enriched data
 */
export class GanttTaskResponseDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  taskId: string;

  @ApiProperty({ example: 'Design UI' })
  name: string;

  @ApiProperty({ example: 'In Progress' })
  status: string;

  @ApiProperty({ example: '#3498db' })
  color: string;

  @ApiProperty({ example: '2026-01-15T09:00:00Z' })
  startTime: Date;

  @ApiProperty({ example: '2026-01-20T17:00:00Z' })
  endTime: Date;

  @ApiProperty({ description: 'Whether this task is a sub-task of another task', example: false })
  isSubTask: boolean;
}

/**
 * DTO for creating a gantt label event
 */
export class CreateGanttLabelEventDto {
  @ApiProperty({
    description: 'Label ID',
    example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
  })
  @IsUUID()
  @IsNotEmpty()
  labelId: string;

  @ApiProperty({
    description: 'Start time of the label event',
    example: '2026-01-15T09:00:00Z',
  })
  @IsDateString()
  @IsNotEmpty()
  activeFrom: string;

  @ApiProperty({
    description: 'End time of the label event',
    example: '2026-01-20T17:00:00Z',
  })
  @IsDateString()
  @IsNotEmpty()
  activeTo: string;
}

/**
 * DTO for updating a gantt label event
 */
export class UpdateGanttLabelEventDto {
  @ApiPropertyOptional({
    description: 'Start time of the label event',
    example: '2026-01-15T09:00:00Z',
  })
  @IsDateString()
  activeFrom?: string;

  @ApiPropertyOptional({
    description: 'End time of the label event',
    example: '2026-01-20T17:00:00Z',
  })
  @IsDateString()
  activeTo?: string;
}

/**
 * DTO for individual label event
 */
export class LabelEventDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  eventId: string;

  @ApiProperty({ example: '2026-01-15T09:00:00Z' })
  activeFrom: Date;

  @ApiProperty({ example: '2026-01-20T17:00:00Z' })
  activeTo: Date;
}

/**
 * DTO for gantt label with nested events
 */
export class GanttLabelResponseDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  labelId: string;

  @ApiProperty({ example: 'Budget Issue' })
  name: string;

  @ApiProperty({ example: '#EF4444' })
  color: string;

  @ApiProperty({ example: null, nullable: true })
  icon: string | null;

  @ApiProperty({ type: [LabelEventDto], description: 'Array of label events' })
  events: LabelEventDto[];
}

/**
 * DTO for complete gantt chart data
 */
export class GanttChartResponseDto {
  @ApiProperty({ type: GanttProjectDto, description: 'Project information' })
  project: GanttProjectDto;

  @ApiProperty({ type: [GanttTaskResponseDto], description: 'All tasks with their timeline and status data' })
  tasks: GanttTaskResponseDto[];

  @ApiProperty({ type: [GanttLabelResponseDto], description: 'All labels with their events grouped' })
  labels: GanttLabelResponseDto[];
}

/**
 * DTO for single label event response with related objects (for CRUD operations)
 */
export class GanttLabelEventResponseDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  id: string;

  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  projectId: string;

  @ApiProperty({ description: 'Label', type: GanttLabelDto })
  label: GanttLabelDto;

  @ApiProperty({ example: '2026-01-15T09:00:00Z' })
  activeFrom: Date;

  @ApiProperty({ example: '2026-01-20T17:00:00Z' })
  activeTo: Date;

  @ApiProperty({ description: 'Creator user', type: GanttUserDto })
  creator: GanttUserDto;

  @ApiProperty({ example: '2026-01-10T10:00:00Z' })
  createdAt: Date;

  @ApiProperty({ example: '2026-01-10T10:00:00Z' })
  updatedAt: Date;
}
