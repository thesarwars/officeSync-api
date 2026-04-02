import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsEnum,
  IsUUID,
  IsArray,
  IsNumber,
  IsDateString,
  Min,
  IsBooleanString,
} from 'class-validator';
import { Exclude, Expose } from 'class-transformer';
import { ProjectUpdateResponseDto } from '../../content/dto/content.dto';

/**
 * Project priority enum
 */
export enum ProjectPriority {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
}

/**
 * DTO for creating a new project
 */
export class CreateProjectDto {
  @ApiProperty({ description: 'Project name' })
  @IsString()
  name: string;

  @ApiPropertyOptional({
    description: 'Unique identifier for the project (e.g., "ENG", "SALES"). Auto-generated from name if not provided.',
  })
  @IsOptional()
  @IsString()
  identifier?: string;

  @ApiPropertyOptional({ description: 'Team UUID associated with the project' })
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({ description: 'Project status UUID (FK to project_statuses)' })
  @IsOptional()
  @IsUUID()
  statusId?: string;

  @ApiPropertyOptional({ description: 'Project icon/emoji' })
  @IsOptional()
  @IsString()
  icon?: string;

  @ApiPropertyOptional({ description: 'Short summary of the project' })
  @IsOptional()
  @IsString()
  shortSummary?: string;

  @ApiPropertyOptional({ description: 'Project lead user UUID' })
  @IsOptional()
  @IsUUID()
  leadId?: string;

  @ApiPropertyOptional({ description: 'Array of assignee user UUIDs', type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  assignees?: string[];

  @ApiPropertyOptional({
    description: 'Project priority',
    enum: ProjectPriority,
    default: ProjectPriority.MEDIUM,
  })
  @IsOptional()
  @IsEnum(ProjectPriority)
  priority?: ProjectPriority;

  @ApiPropertyOptional({ description: 'Project budget (numeric value)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  budget?: number;

  @ApiPropertyOptional({ description: 'Project description' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ description: 'Project start date (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ description: 'Project end date (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ description: 'Email conversation ID from Microsoft Graph to link with project' })
  @IsOptional()
  @IsString()
  conversationId?: string;

  @ApiPropertyOptional({ description: 'Email subject snapshot' })
  @IsOptional()
  @IsString()
  subjectSnapshot?: string;

  @ApiPropertyOptional({ description: 'Array of file UUIDs to attach to the project', type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  fileIds?: string[];

  @ApiPropertyOptional({ description: 'Array of label UUIDs to activate on the project', type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  labelIds?: string[];
}

/**
 * DTO for updating an existing project
 */
export class UpdateProjectDto extends PartialType(CreateProjectDto) {}

/**
 * Nested DTO for user reference in project response
 */
export class ProjectUserDto {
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
 * Nested DTO for team reference in project response
 */
export class ProjectTeamDto {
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
 * Nested DTO for status reference in project response
 */
export class ProjectStatusDto {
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
 * Nested DTO for active label in project response
 */
export class ProjectActiveLabelDto {
  @ApiProperty({ description: 'Label UUID' })
  id: string;

  @ApiProperty({ description: 'Label name' })
  name: string;

  @ApiPropertyOptional({ description: 'Label icon' })
  icon?: string | null;

  @ApiProperty({ description: 'Label color' })
  color: string;

  @ApiProperty({ description: 'When the label was activated on this project' })
  activeFrom: Date | string;
}

/**
 * Response DTO for project data with related objects
 */
export class ProjectResponseDto {
  @ApiProperty({ description: 'Project UUID' })
  id: string;

  @ApiProperty({ description: 'Project identifier' })
  identifier: string;

  @ApiProperty({ description: 'Project name' })
  name: string;

  @ApiPropertyOptional({ description: 'Project icon/emoji' })
  icon?: string | null;

  @ApiPropertyOptional({ description: 'Short summary of the project' })
  shortSummary?: string | null;

  @ApiPropertyOptional({ description: 'Project description' })
  description?: string | null;

  @ApiProperty({ description: 'Project priority', enum: ProjectPriority })
  priority: 'low' | 'medium' | 'high';

  @ApiPropertyOptional({ description: 'Project budget' })
  budget?: number | null;

  @ApiPropertyOptional({ description: 'Project start date' })
  startDate?: string | null;

  @ApiPropertyOptional({ description: 'Project end date' })
  endDate?: string | null;

  @ApiPropertyOptional({ description: 'Project status object', type: ProjectStatusDto })
  status?: ProjectStatusDto | null;

  @ApiPropertyOptional({ description: 'Team object', type: ProjectTeamDto })
  team?: ProjectTeamDto | null;

  @ApiPropertyOptional({ description: 'Project lead object', type: ProjectUserDto })
  lead?: ProjectUserDto | null;

  @ApiProperty({ description: 'Array of assignee objects', type: [ProjectUserDto] })
  assignees: ProjectUserDto[];

  @ApiProperty({ description: 'User who created the project', type: ProjectUserDto })
  createdBy: ProjectUserDto;

  @ApiProperty({ description: 'Project creation date' })
  createdAt?: Date | string | null;

  @ApiProperty({ description: 'Last updated date' })
  updatedAt?: Date | string | null;

  @ApiProperty({ description: 'Array of currently active labels', type: [ProjectActiveLabelDto] })
  activeLabels: ProjectActiveLabelDto[];

  @ApiPropertyOptional({ description: 'Latest project update', type: () => ProjectUpdateResponseDto })
  latestUpdate?: ProjectUpdateResponseDto | null;

  @ApiProperty({ description: 'Number of tasks in this project' })
  taskCount: number;

  @ApiProperty({ description: 'Whether the project is archived (soft-deleted)' })
  isDeleted: boolean;

  @ApiPropertyOptional({ description: 'Deletion timestamp (only present when item is archived)' })
  deletedAt?: Date | string | null;
}

/**
 * Query DTO for delete project options
 */
export class DeleteProjectQueryDto {
  @ApiPropertyOptional({ description: 'If true, also archive all tasks in this project' })
  @IsOptional()
  @IsBooleanString()
  deleteTasks?: string;
}

/**
 * DTO for linking an email conversation to a project
 */
export class LinkEmailDto {
  @ApiProperty({ description: 'Conversation ID from Microsoft Graph' })
  @IsString()
  conversationId: string;

  @ApiPropertyOptional({ description: 'Email subject snapshot' })
  @IsOptional()
  @IsString()
  subjectSnapshot?: string;
}

/**
 * Nested DTO for user who linked the email
 */
export class ProjectEmailUserDto {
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
 * Simplified email recipient DTO
 */
export class ProjectEmailRecipientDto {
  @ApiProperty({ description: 'Email address' })
  email: string;

  @ApiPropertyOptional({ description: 'Recipient name' })
  name?: string;
}

/**
 * Email conversation summary for inbox-like list view
 */
export class ProjectEmailConversationDto {
  @ApiProperty({ description: 'Conversation ID' })
  id: string;

  @ApiProperty({ description: 'Subject of latest message' })
  subject: string;

  @ApiProperty({ description: 'Preview text from latest message' })
  preview: string;

  @ApiProperty({ description: 'Sender of latest message', type: ProjectEmailRecipientDto })
  from: ProjectEmailRecipientDto;

  @ApiProperty({ description: 'Whether conversation has attachments' })
  hasAttachments: boolean;

  @ApiProperty({ description: 'Whether latest message is read' })
  isRead: boolean;

  @ApiProperty({ description: 'Last message received timestamp' })
  receivedDateTime: Date;

  @ApiProperty({ description: 'Last message sent timestamp' })
  sentDateTime: Date;
}

/**
 * Response DTO for linked project email with conversation data
 */
export class ProjectEmailResponseDto {
  @ApiProperty({ description: 'Link UUID' })
  id: string;

  @ApiProperty({ description: 'Project UUID' })
  projectId: string;

  @ApiProperty({ description: 'Email conversation data', type: ProjectEmailConversationDto })
  conversation: ProjectEmailConversationDto;

  @ApiProperty({ description: 'User who linked the email', type: ProjectEmailUserDto })
  linkedBy: ProjectEmailUserDto;

  @ApiProperty({ description: 'Timestamp when the email was linked' })
  linkedAt: Date;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;
}

/**
 * DTO for project settings (if needed in the future)
 */
export class ProjectSettingsDto {
  // Custom project settings as key-value pairs
  [key: string]: any;
}
