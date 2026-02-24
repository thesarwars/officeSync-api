import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsBoolean,
  IsInt,
  Min,
  IsHexColor,
  IsEnum,
  IsObject,
  IsNotEmpty,
  MaxLength,
} from 'class-validator';

/**
 * ==========================================
 * Profile Settings DTOs
 * ==========================================
 */
export class UpdateProfileSettingsDto {
  @ApiPropertyOptional({ description: 'User display name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  displayName?: string;

  @ApiPropertyOptional({ description: 'User avatar URL' })
  @IsOptional()
  @IsString()
  avatarUrl?: string;

  @ApiPropertyOptional({ description: 'User timezone (e.g., America/New_York)' })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({ description: 'Email signature' })
  @IsOptional()
  @IsString()
  signature?: string;
}

export class ProfileSettingsResponseDto {
  @ApiProperty({ description: 'User email address' })
  email: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty()
  avatarUrl: string | null;

  @ApiProperty()
  timezone: string | null;

  @ApiProperty()
  signature: string | null;
}

/**
 * ==========================================
 * Notification Settings DTOs
 * ==========================================
 */
export class UpdateNotificationSettingsDto {
  @ApiPropertyOptional({ description: 'Enable/disable email notifications' })
  @IsOptional()
  @IsBoolean()
  emailNotifications?: boolean;

  @ApiPropertyOptional({ description: 'Enable/disable push notifications' })
  @IsOptional()
  @IsBoolean()
  pushNotifications?: boolean;

  @ApiPropertyOptional({ description: 'Enable/disable mention notifications' })
  @IsOptional()
  @IsBoolean()
  mentionNotifications?: boolean;

  @ApiPropertyOptional({ description: 'Enable/disable task assignment notifications' })
  @IsOptional()
  @IsBoolean()
  taskAssignmentNotifications?: boolean;

  @ApiPropertyOptional({ description: 'Enable/disable project assignment notifications' })
  @IsOptional()
  @IsBoolean()
  projectAssignmentNotifications?: boolean;

  @ApiPropertyOptional({ description: 'Notify on new comments on files' })
  @IsOptional()
  @IsBoolean()
  newCommentsOnFiles?: boolean;

  @ApiPropertyOptional({ description: 'Notify on workspace plan renewal' })
  @IsOptional()
  @IsBoolean()
  workspacePlanRenewal?: boolean;

  @ApiPropertyOptional({
    description: 'Notification settings as JSON object',
    type: Object,
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  notifications?: Record<string, any>;
}

export class NotificationSettingsResponseDto {
  @ApiProperty({ type: Object, description: 'Notification preferences', additionalProperties: true })
  notifications: Record<string, any>;
}

/**
 * ==========================================
 * General Settings DTOs
 * ==========================================
 */
export enum ProjectView {
  LIST = 'list',
  GRID = 'grid',
  KANBAN = 'kanban',
  GANTT = 'gantt',
}

export enum TaskView {
  LIST = 'list',
  GRID = 'grid',
  KANBAN = 'kanban',
  GANTT = 'gantt',
}

export class UpdateGeneralSettingsDto {
  @ApiPropertyOptional({ description: 'Show/hide unique task ID in UI' })
  @IsOptional()
  @IsBoolean()
  showTaskId?: boolean;

  @ApiPropertyOptional({ description: 'Show/hide team identifier key in UI' })
  @IsOptional()
  @IsBoolean()
  showTeamIdentifier?: boolean;

  @ApiPropertyOptional({ description: 'Default project view', enum: ProjectView })
  @IsOptional()
  @IsEnum(ProjectView)
  defaultProjectView?: ProjectView;

  @ApiPropertyOptional({ description: 'Default task view', enum: TaskView })
  @IsOptional()
  @IsEnum(TaskView)
  defaultTaskView?: TaskView;
}

export class GeneralSettingsResponseDto {
  @ApiProperty({ description: 'Show/hide unique task ID' })
  showTaskId: boolean;

  @ApiProperty({ description: 'Show/hide team identifier key' })
  showTeamIdentifier: boolean;

  @ApiProperty({ enum: ProjectView })
  defaultProjectView: 'list' | 'grid' | 'kanban' | 'gantt';

  @ApiProperty({ enum: TaskView })
  defaultTaskView: 'list' | 'grid' | 'kanban' | 'gantt';
}

/**
 * ==========================================
 * Project Labels DTOs
 * ==========================================
 */
export class CreateProjectLabelDto {
  @ApiProperty({ description: 'Label name' })
  @IsNotEmpty()
  @IsString()
  @MaxLength(50)
  name: string;

  @ApiPropertyOptional({ description: 'Label icon (emoji or icon name)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  icon?: string;

  @ApiProperty({ description: 'Label color (hex code)' })
  @IsNotEmpty()
  @IsHexColor()
  color: string;
}

export class UpdateProjectLabelDto {
  @ApiPropertyOptional({ description: 'Label name' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  name?: string;

  @ApiPropertyOptional({ description: 'Label icon (emoji or icon name)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  icon?: string;

  @ApiPropertyOptional({ description: 'Label color (hex code)' })
  @IsOptional()
  @IsHexColor()
  color?: string;
}

export class ProjectLabelResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true })
  icon: string | null;

  @ApiProperty()
  color: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/**
 * ==========================================
 * Task Labels DTOs
 * ==========================================
 */
export class CreateTaskLabelDto {
  @ApiProperty({ description: 'Label name' })
  @IsNotEmpty()
  @IsString()
  @MaxLength(50)
  name: string;

  @ApiPropertyOptional({ description: 'Label icon (emoji or icon name)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  icon?: string;

  @ApiProperty({ description: 'Label color (hex code)' })
  @IsNotEmpty()
  @IsHexColor()
  color: string;
}

export class UpdateTaskLabelDto {
  @ApiPropertyOptional({ description: 'Label name' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  name?: string;

  @ApiPropertyOptional({ description: 'Label icon (emoji or icon name)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  icon?: string;

  @ApiPropertyOptional({ description: 'Label color (hex code)' })
  @IsOptional()
  @IsHexColor()
  color?: string;
}

export class TaskLabelResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true })
  icon: string | null;

  @ApiProperty()
  color: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/**
 * ==========================================
 * Project Statuses DTOs
 * ==========================================
 */
export class CreateProjectStatusDto {
  @ApiProperty({ description: 'Status name' })
  @IsNotEmpty()
  @IsString()
  @MaxLength(50)
  name: string;

  @ApiProperty({ description: 'Status color (hex code)' })
  @IsNotEmpty()
  @IsHexColor()
  color: string;

  @ApiProperty({ description: 'Order/position in kanban board' })
  @IsNotEmpty()
  @IsInt()
  @Min(0)
  order: number;

  @ApiPropertyOptional({ description: 'Is this the default status?' })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateProjectStatusDto {
  @ApiPropertyOptional({ description: 'Status name' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  name?: string;

  @ApiPropertyOptional({ description: 'Status color (hex code)' })
  @IsOptional()
  @IsHexColor()
  color?: string;

  @ApiPropertyOptional({ description: 'Order/position in kanban board' })
  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;

  @ApiPropertyOptional({ description: 'Is this the default status?' })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateProjectStatusesOrderDto {
  @ApiProperty({ description: 'Array of status IDs in desired order', type: [String] })
  @IsNotEmpty()
  statuses: Array<{ id: string; order: number }>;
}

export class ProjectStatusResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  color: string;

  @ApiProperty()
  order: number;

  @ApiProperty()
  isDefault: boolean;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/**
 * ==========================================
 * Task Statuses DTOs
 * ==========================================
 */
export class CreateTaskStatusDto {
  @ApiProperty({ description: 'Status name' })
  @IsNotEmpty()
  @IsString()
  @MaxLength(50)
  name: string;

  @ApiProperty({ description: 'Status color (hex code)' })
  @IsNotEmpty()
  @IsHexColor()
  color: string;

  @ApiProperty({ description: 'Order/position in kanban board' })
  @IsNotEmpty()
  @IsInt()
  @Min(0)
  order: number;

  @ApiPropertyOptional({ description: 'Is this the default status?' })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateTaskStatusDto {
  @ApiPropertyOptional({ description: 'Status name' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  name?: string;

  @ApiPropertyOptional({ description: 'Status color (hex code)' })
  @IsOptional()
  @IsHexColor()
  color?: string;

  @ApiPropertyOptional({ description: 'Order/position in kanban board' })
  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;

  @ApiPropertyOptional({ description: 'Is this the default status?' })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateTaskStatusesOrderDto {
  @ApiProperty({ description: 'Array of status IDs in desired order', type: [String] })
  @IsNotEmpty()
  statuses: Array<{ id: string; order: number }>;
}

export class TaskStatusResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  color: string;

  @ApiProperty()
  order: number;

  @ApiProperty()
  isDefault: boolean;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/**
 * ==========================================
 * Project Update Types DTOs
 * ==========================================
 */
export class CreateProjectUpdateTypeDto {
  @ApiProperty({ description: 'Update type name (e.g., "On Track", "At Risk")' })
  @IsNotEmpty()
  @IsString()
  @MaxLength(50)
  name: string;

  @ApiPropertyOptional({ description: 'Update icon (emoji or icon name)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  icon?: string;

  @ApiProperty({ description: 'Update color (hex code)' })
  @IsNotEmpty()
  @IsHexColor()
  color: string;

  @ApiProperty({ description: 'Order/position for sorting' })
  @IsNotEmpty()
  @IsInt()
  @Min(0)
  order: number;
}

export class UpdateProjectUpdateTypeDto {
  @ApiPropertyOptional({ description: 'Update type name' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  name?: string;

  @ApiPropertyOptional({ description: 'Update icon (emoji or icon name)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  icon?: string;

  @ApiPropertyOptional({ description: 'Update color (hex code)' })
  @IsOptional()
  @IsHexColor()
  color?: string;

  @ApiPropertyOptional({ description: 'Order/position for sorting' })
  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;
}

export class ProjectUpdateTypeResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true })
  icon: string | null;

  @ApiProperty()
  color: string;

  @ApiProperty()
  order: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}
