import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsString, IsOptional, IsEnum, IsUUID, IsArray, IsNumber, IsDateString, Min } from 'class-validator';
import { Exclude, Expose } from 'class-transformer';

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

  @ApiPropertyOptional({ description: 'Unique identifier for the project (e.g., "ENG", "SALES"). Auto-generated from name if not provided.' })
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
}

/**
 * DTO for updating an existing project
 */
export class UpdateProjectDto extends PartialType(CreateProjectDto) {}

/**
 * Response DTO for project data
 */
export class ProjectResponseDto {
  @ApiProperty({ description: 'Project UUID' })
  id: string;

  @ApiProperty({ description: 'Project identifier' })
  identifier: string;

  @ApiPropertyOptional({ description: 'Team UUID' })
  teamId?: string | null;

  @ApiProperty({ description: 'Project name' })
  name: string;

  @ApiPropertyOptional({ description: 'Project status UUID (FK to project_statuses)' })
  statusId?: string | null;

  @ApiPropertyOptional({ description: 'Project icon/emoji' })
  icon?: string | null;

  @ApiPropertyOptional({ description: 'Short summary of the project' })
  shortSummary?: string | null;

  @ApiPropertyOptional({ description: 'Project lead user UUID' })
  leadId?: string | null;

  @ApiProperty({ description: 'Array of assignee user UUIDs', type: [String] })
  assignees: string[];

  @ApiProperty({ description: 'Project priority', enum: ProjectPriority })
  priority: 'low' | 'medium' | 'high';

  @ApiPropertyOptional({ description: 'Project budget' })
  budget?: number | null;

  @ApiPropertyOptional({ description: 'Project description' })
  description?: string | null;

  @ApiPropertyOptional({ description: 'Project start date' })
  startDate?: string | null;

  @ApiPropertyOptional({ description: 'Project end date' })
  endDate?: string | null;

  @ApiProperty({ description: 'User UUID who created the project' })
  createdBy: string;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;

  @ApiPropertyOptional({ description: 'Soft deletion timestamp' })
  deletedAt?: Date | null;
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
 * Response DTO for linked project email
 */
export class ProjectEmailResponseDto {
  @ApiProperty({ description: 'Link UUID' })
  id: string;

  @ApiProperty({ description: 'Project UUID' })
  projectId: string;

  @ApiProperty({ description: 'Email conversation ID' })
  conversationId: string;

  @ApiPropertyOptional({ description: 'Email subject snapshot' })
  subjectSnapshot?: string | null;

  @ApiProperty({ description: 'User UUID who linked the email' })
  linkedBy: string;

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
