import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsEnum,
  IsUrl,
  IsObject,
  ValidateNested,
  IsBoolean,
  IsBooleanString,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * User role enum
 */
export enum UserRole {
  OWNER = 'owner',
  ADMIN = 'admin',
  MANAGER = 'manager',
  MEMBER = 'member',
}

/**
 * Notification settings
 */
export class NotificationSettings {
  @ApiProperty({ description: 'Email notifications enabled' })
  @IsBoolean()
  email: boolean;

  @ApiProperty({ description: 'Push notifications enabled' })
  @IsBoolean()
  push: boolean;

  @ApiProperty({ description: 'Mention notifications enabled' })
  @IsBoolean()
  mentions: boolean;

  @ApiProperty({ description: 'Task notifications enabled' })
  @IsBoolean()
  tasks: boolean;

  @ApiProperty({ description: 'Calendar notifications enabled' })
  @IsBoolean()
  calendar: boolean;

  @ApiProperty({ description: 'Reminder notifications enabled' })
  @IsBoolean()
  reminders: boolean;

  @ApiProperty({ description: 'New comments on files notifications enabled' })
  @IsBoolean()
  newCommentsOnFiles: boolean;

  @ApiProperty({ description: 'Workspace plan renewal notifications enabled' })
  @IsBoolean()
  workspacePlanRenewal: boolean;
}

/**
 * UI settings
 */
export class UISettings {
  @ApiPropertyOptional({ description: 'UI theme', enum: ['light', 'dark', 'system'] })
  @IsOptional()
  @IsEnum(['light', 'dark', 'system'])
  theme?: 'light' | 'dark' | 'system';

  @ApiPropertyOptional({ description: 'Language code' })
  @IsOptional()
  @IsString()
  language?: string;

  @ApiPropertyOptional({ description: 'Date format' })
  @IsOptional()
  @IsString()
  dateFormat?: string;

  @ApiPropertyOptional({ description: 'Time format', enum: ['12h', '24h'] })
  @IsOptional()
  @IsEnum(['12h', '24h'])
  timeFormat?: '12h' | '24h';
}

/**
 * DTO for updating user information
 */
export class UpdateUserDto {
  @ApiPropertyOptional({ description: 'Display name' })
  @IsOptional()
  @IsString()
  displayName?: string;

  @ApiPropertyOptional({ description: 'Avatar URL' })
  @IsOptional()
  @IsUrl()
  avatarUrl?: string;

  @ApiPropertyOptional({
    description: 'User role (admin/owner only)',
    enum: UserRole,
  })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;
}

/**
 * DTO for updating user preferences
 */
export class UpdateUserPreferencesDto {
  @ApiPropertyOptional({ description: 'Timezone (e.g., America/New_York)' })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({ description: 'Email signature' })
  @IsOptional()
  @IsString()
  signature?: string;

  @ApiPropertyOptional({
    description: 'Notification settings',
    type: NotificationSettings,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => NotificationSettings)
  notifications?: NotificationSettings;

  @ApiPropertyOptional({
    description: 'UI settings',
    type: UISettings,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UISettings)
  uiSettings?: UISettings;
}

/**
 * Response DTO for user data
 */
/**
 * Team membership info for a user
 */
export class UserTeamDto {
  @ApiProperty({ description: 'Team UUID' })
  teamId: string;

  @ApiProperty({ description: 'Team name' })
  teamName: string;

  @ApiProperty({ description: 'Team identifier' })
  identifier: string;

  @ApiProperty({ description: 'Role in team', enum: ['lead', 'member'] })
  role: 'lead' | 'member';

  @ApiProperty({ description: 'Whether the team is archived (soft-deleted)' })
  isDeleted: boolean;
}

export class UserResponseDto {
  @ApiProperty({ description: 'User UUID' })
  id: string;

  @ApiProperty({ description: 'Tenant UUID', nullable: true })
  tenantId: string | null;

  @ApiProperty({ description: 'Microsoft user ID', nullable: true })
  msUserId: string | null;

  @ApiProperty({ description: 'Email address' })
  email: string;

  @ApiProperty({ description: 'Display name' })
  displayName: string;

  @ApiPropertyOptional({ description: 'Avatar URL' })
  avatarUrl?: string | null;

  @ApiProperty({ description: 'User role', enum: UserRole })
  role: 'owner' | 'admin' | 'manager' | 'member' | 'guest';

  @ApiPropertyOptional({ description: 'Team membership info', type: UserTeamDto, nullable: true })
  team?: UserTeamDto | null;

  @ApiProperty({ description: 'Number of projects assigned to this user' })
  assignedProjectsCount: number;

  @ApiProperty({ description: 'Number of tasks assigned to this user' })
  assignedTasksCount: number;

  @ApiPropertyOptional({ description: 'Last seen timestamp' })
  lastSeenAt?: Date | null;

  @ApiProperty({ description: 'Whether the member is archived (soft-deleted)' })
  isDeleted: boolean;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;

  @ApiPropertyOptional({ description: 'Deletion timestamp (only present when item is archived)' })
  deletedAt?: Date | null;
}

/**
 * Query DTO for listing members with optional archive filters
 */
export class MemberListQueryDto {
  @ApiPropertyOptional({ description: 'If true, return only archived (soft-deleted) members. Admin-only.' })
  @IsOptional()
  @IsBooleanString()
  deletedOnly?: string;

  @ApiPropertyOptional({ description: 'If true, include archived members alongside active ones. Admin-only.' })
  @IsOptional()
  @IsBooleanString()
  includeDeleted?: string;
}

/**
 * Response DTO for user preferences
 */
export class UserPreferencesResponseDto {
  @ApiProperty({ description: 'Preference UUID' })
  id: string;

  @ApiProperty({ description: 'User UUID' })
  userId: string;

  @ApiPropertyOptional({ description: 'Timezone' })
  timezone?: string | null;

  @ApiPropertyOptional({ description: 'Email signature' })
  signature?: string | null;

  @ApiPropertyOptional({
    description: 'Notification settings',
    type: NotificationSettings,
  })
  notifications?: NotificationSettings | null;

  @ApiPropertyOptional({
    description: 'UI settings',
    type: UISettings,
  })
  uiSettings?: UISettings | null;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;
}

/**
 * Combined response DTO with user and preferences
 */
export class UserWithPreferencesResponseDto extends UserResponseDto {
  @ApiPropertyOptional({
    description: 'User preferences',
    type: UserPreferencesResponseDto,
  })
  preferences?: UserPreferencesResponseDto;
}
