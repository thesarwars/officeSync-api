import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsEnum,
  IsUUID,
  IsArray,
  IsDateString,
  IsNumber,
  Min,
  IsBooleanString,
} from 'class-validator';

/**
 * Task priority enum (shared with Project)
 */
export enum TaskPriority {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
}

/**
 * DTO for creating a new task
 */
export class CreateTaskDto {
  @ApiPropertyOptional({ description: 'Project UUID the task belongs to' })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiProperty({ description: 'Task name' })
  @IsString()
  name: string;

  @ApiPropertyOptional({ description: 'Task status UUID (FK to task_statuses)' })
  @IsOptional()
  @IsUUID()
  statusId?: string;

  @ApiPropertyOptional({ description: 'Team UUID the task belongs to' })
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({ description: 'Array of assignee user UUIDs', type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  assignees?: string[];

  @ApiPropertyOptional({
    description: 'Task priority',
    enum: TaskPriority,
    default: TaskPriority.MEDIUM,
  })
  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional({ description: 'Task start date (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ description: 'Task end date (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ description: 'Task budget (numeric value)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  budget?: number;

  @ApiPropertyOptional({ description: 'Short summary of the task' })
  @IsOptional()
  @IsString()
  shortSummary?: string;

  @ApiPropertyOptional({ description: 'Task description' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ description: 'Parent task UUID (for sub-tasks)' })
  @IsOptional()
  @IsUUID()
  parentTaskId?: string;

  @ApiPropertyOptional({ description: 'Email message ID from Microsoft Graph to link with task' })
  @IsOptional()
  @IsString()
  messageId?: string;

  @ApiPropertyOptional({ description: 'Email subject snapshot' })
  @IsOptional()
  @IsString()
  subjectSnapshot?: string;

  @ApiPropertyOptional({ description: 'Array of file UUIDs to attach to the task', type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  fileIds?: string[];

  @ApiPropertyOptional({ description: 'Array of label UUIDs to activate on the task', type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  labelIds?: string[];
}

/**
 * DTO for updating an existing task
 */
export class UpdateTaskDto extends PartialType(CreateTaskDto) {}

/**
 * Nested DTO for user reference in task response
 */
export class TaskUserDto {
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

  @ApiProperty({ description: 'Number of projects assigned to this user' })
  assignedProjectsCount: number;

  @ApiProperty({ description: 'Number of tasks assigned to this user' })
  assignedTasksCount: number;

  @ApiProperty({ description: 'Whether the user is archived (soft-deleted)' })
  isDeleted: boolean;
}

/**
 * Nested DTO for team reference in task response
 */
export class TaskTeamDto {
  @ApiProperty({ description: 'Team UUID' })
  id: string;

  @ApiProperty({ description: 'Team name' })
  name: string;

  @ApiProperty({ description: 'Team identifier' })
  identifier: string;

  @ApiPropertyOptional({ description: 'Team icon' })
  icon?: string | null;

  @ApiProperty({ description: 'Whether the team is archived (soft-deleted)' })
  isDeleted: boolean;
}

/**
 * Nested DTO for status reference in task response
 */
export class TaskStatusDto {
  @ApiProperty({ description: 'Status UUID' })
  id: string;

  @ApiProperty({ description: 'Status name' })
  name: string;

  @ApiProperty({ description: 'Status color' })
  color: string;

  @ApiProperty({ description: 'Status order' })
  order: number;
}

/**
 * Nested DTO for project reference in task response
 */
export class TaskProjectDto {
  @ApiProperty({ description: 'Project UUID' })
  id: string;

  @ApiProperty({ description: 'Project name' })
  name: string;

  @ApiProperty({ description: 'Project identifier' })
  identifier: string;

  @ApiPropertyOptional({ description: 'Project icon' })
  icon?: string | null;

  @ApiProperty({ description: 'Whether the project is archived (soft-deleted)' })
  isDeleted: boolean;
}

/**
 * Nested DTO for parent task reference in sub-task response
 */
export class ParentTaskDto {
  @ApiProperty({ description: 'Parent task UUID' })
  id: string;

  @ApiProperty({ description: 'Parent task identifier (e.g., "ENG-123")' })
  taskIdentifier: string;

  @ApiProperty({ description: 'Parent task name' })
  name: string;

  @ApiProperty({ description: 'Parent task priority', enum: TaskPriority })
  priority: string;

  @ApiPropertyOptional({ description: 'Parent task status', type: TaskStatusDto })
  status: TaskStatusDto | null;

  @ApiProperty({ description: 'Number of sub-tasks under the parent task' })
  subTaskCount: number;

  @ApiProperty({ description: 'Whether the parent task is archived (soft-deleted)' })
  isDeleted: boolean;
}

/**
 * Nested DTO for active label in task response
 */
export class TaskActiveLabelDto {
  @ApiProperty({ description: 'Label UUID' })
  id: string;

  @ApiProperty({ description: 'Label name' })
  name: string;

  @ApiPropertyOptional({ description: 'Label icon' })
  icon?: string | null;

  @ApiProperty({ description: 'Label color' })
  color: string;

  @ApiProperty({ description: 'When the label was activated on this task' })
  activeFrom: Date | string;
}

/**
 * Response DTO for task data with related objects
 */
export class TaskResponseDto {
  @ApiProperty({ description: 'Task UUID' })
  id: string;

  @ApiProperty({ description: 'Task identifier (e.g., "ENG-123" or "TASK-456")' })
  taskIdentifier: string;

  @ApiProperty({ description: 'Task name' })
  name: string;

  @ApiPropertyOptional({ description: 'Short summary of the task' })
  shortSummary?: string | null;

  @ApiPropertyOptional({ description: 'Task description' })
  description?: string | null;

  @ApiProperty({ description: 'Task priority', enum: TaskPriority })
  priority: 'low' | 'medium' | 'high';

  @ApiPropertyOptional({ description: 'Task budget' })
  budget?: number | null;

  @ApiPropertyOptional({ description: 'Task start date' })
  startDate?: string | null;

  @ApiPropertyOptional({ description: 'Task end date' })
  endDate?: string | null;

  @ApiPropertyOptional({ description: 'Project object', type: TaskProjectDto })
  project?: TaskProjectDto | null;

  @ApiPropertyOptional({ description: 'Parent task object (for sub-tasks)', type: ParentTaskDto })
  parentTask?: ParentTaskDto | null;

  @ApiPropertyOptional({ description: 'Task status object', type: TaskStatusDto })
  status?: TaskStatusDto | null;

  @ApiPropertyOptional({ description: 'Team object', type: TaskTeamDto })
  team?: TaskTeamDto | null;

  @ApiProperty({ description: 'Array of assignee objects', type: [TaskUserDto] })
  assignees: TaskUserDto[];

  @ApiProperty({ description: 'User who created the task', type: TaskUserDto })
  createdBy: TaskUserDto;

  @ApiProperty({ description: 'Task creation date' })
  createdAt: Date | string | null;

  @ApiProperty({ description: 'Last updated date' })
  updatedAt: Date | string | null;

  @ApiProperty({ description: 'Array of currently active labels', type: [TaskActiveLabelDto] })
  activeLabels: TaskActiveLabelDto[];

  @ApiProperty({ description: 'Number of sub-tasks under this task' })
  subTaskCount: number;

  @ApiProperty({ description: 'Whether the task is archived (soft-deleted)' })
  isDeleted: boolean;

  @ApiPropertyOptional({ description: 'Deletion timestamp (only present when item is archived)' })
  deletedAt?: Date | string | null;
}

/**
 * Query DTO for delete task options
 */
export class DeleteTaskQueryDto {
  @ApiPropertyOptional({ description: 'If true, also archive all sub-tasks of this task' })
  @IsOptional()
  @IsBooleanString()
  deleteSubTasks?: string;
}

/**
 * DTO for linking an email message to a task
 */
export class LinkMessageDto {
  @ApiProperty({ description: 'Message ID from Microsoft Graph' })
  @IsString()
  messageId: string;

  @ApiPropertyOptional({ description: 'Email subject snapshot' })
  @IsOptional()
  @IsString()
  subjectSnapshot?: string;
}

/**
 * Email recipient DTO for task emails
 */
export class TaskEmailRecipientDto {
  @ApiProperty({ description: 'Email address' })
  email: string;

  @ApiPropertyOptional({ description: 'Recipient name' })
  name?: string;
}

/**
 * Email message data DTO for task emails
 */
export class TaskEmailMessageDto {
  @ApiProperty({ description: 'Message ID' })
  id: string;

  @ApiProperty({ description: 'Conversation ID' })
  conversationId: string;

  @ApiProperty({ description: 'Email subject' })
  subject: string;

  @ApiProperty({ description: 'Sender', type: TaskEmailRecipientDto })
  from: TaskEmailRecipientDto;

  @ApiProperty({ description: 'Preview text' })
  bodyPreview: string;

  @ApiPropertyOptional({ description: 'Email message body' })
  body?: {
    contentType: string;
    content: string;
  };

  @ApiProperty({ description: 'Whether message is read' })
  isRead: boolean;

  @ApiProperty({ description: 'Whether message has attachments' })
  hasAttachments: boolean;

  @ApiProperty({ description: 'Message importance' })
  importance: string;

  @ApiProperty({ description: 'Received timestamp' })
  receivedDateTime: Date;

  @ApiProperty({ description: 'Sent timestamp' })
  sentDateTime: Date;
}

/**
 * Response DTO for linked task email/message with full message data
 */
export class TaskEmailResponseDto {
  @ApiProperty({ description: 'Link UUID' })
  id: string;

  @ApiProperty({ description: 'Task UUID' })
  taskId: string;

  @ApiProperty({ description: 'Email message data', type: TaskEmailMessageDto })
  message: TaskEmailMessageDto;

  @ApiProperty({ description: 'User who linked the message', type: TaskUserDto })
  linkedBy: TaskUserDto;

  @ApiProperty({ description: 'Timestamp when the message was linked' })
  linkedAt: Date;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;
}
