import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, IsEnum, IsUUID, IsNotEmpty, IsBooleanString } from 'class-validator';

/**
 * Team member role enum
 */
export enum TeamMemberRole {
  LEAD = 'lead',
  MEMBER = 'member',
}

/**
 * DTO for creating a team
 */
export class CreateTeamDto {
  @ApiProperty({ description: 'Team name' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ description: 'Team identifier (unique per tenant)' })
  @IsString()
  @IsNotEmpty()
  identifier: string;

  @ApiPropertyOptional({ description: 'Team icon' })
  @IsOptional()
  @IsString()
  icon?: string;
}

/**
 * DTO for updating a team
 */
export class UpdateTeamDto {
  @ApiPropertyOptional({ description: 'Team name' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ description: 'Team identifier (unique per tenant)' })
  @IsOptional()
  @IsString()
  identifier?: string;

  @ApiPropertyOptional({ description: 'Team icon' })
  @IsOptional()
  @IsString()
  icon?: string;
}

/**
 * Nested DTO for user reference in team
 */
export class TeamUserDto {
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

  @ApiProperty({ description: 'Whether the user is archived (soft-deleted)' })
  isDeleted: boolean;
}

/**
 * Response DTO for team data with related objects
 */
export class TeamResponseDto {
  @ApiProperty({ description: 'Team UUID' })
  id: string;

  @ApiProperty({ description: 'Team name' })
  name: string;

  @ApiProperty({ description: 'Team identifier' })
  identifier: string;

  @ApiPropertyOptional({ description: 'Team icon' })
  icon?: string | null;

  @ApiProperty({ description: 'Creator user', type: TeamUserDto })
  creator: TeamUserDto;

  @ApiProperty({ description: 'Number of team members' })
  memberCount: number;

  @ApiProperty({ description: 'Number of projects assigned to this team' })
  projectCount: number;

  @ApiProperty({ description: 'Number of tasks assigned to this team' })
  taskCount: number;

  @ApiProperty({ description: 'Whether the team is archived (soft-deleted)' })
  isDeleted: boolean;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;

  @ApiPropertyOptional({ description: 'Deletion timestamp (only present when item is archived)' })
  deletedAt?: Date | null;
}

/**
 * Query DTO for listing teams with optional archive filters
 */
export class TeamListQueryDto {
  @ApiPropertyOptional({ description: 'If true, return only archived (soft-deleted) teams. Admin-only.' })
  @IsOptional()
  @IsBooleanString()
  deletedOnly?: string;

  @ApiPropertyOptional({ description: 'If true, include archived teams alongside active ones. Admin-only.' })
  @IsOptional()
  @IsBooleanString()
  includeDeleted?: string;
}

/**
 * DTO for adding a member to a team
 */
export class AddTeamMemberDto {
  @ApiProperty({ description: 'User UUID to add to the team' })
  @IsUUID()
  @IsNotEmpty()
  userId: string;

  @ApiPropertyOptional({
    description: 'Team role for the member',
    enum: TeamMemberRole,
    default: TeamMemberRole.MEMBER,
  })
  @IsOptional()
  @IsEnum(TeamMemberRole)
  role?: TeamMemberRole;
}

/**
 * DTO for updating a team member's role
 */
export class UpdateTeamMemberDto {
  @ApiProperty({
    description: 'Team role for the member',
    enum: TeamMemberRole,
  })
  @IsEnum(TeamMemberRole)
  role: TeamMemberRole;
}

/**
 * Response DTO for team member data with related objects
 */
export class TeamMemberResponseDto {
  @ApiProperty({ description: 'Team member UUID' })
  id: string;

  @ApiProperty({ description: 'User', type: TeamUserDto })
  user: TeamUserDto;

  @ApiProperty({ description: 'Team member role', enum: TeamMemberRole })
  role: 'lead' | 'member';

  @ApiProperty({ description: 'Number of projects assigned to this member' })
  assignedProjectsCount: number;

  @ApiProperty({ description: 'Number of tasks assigned to this member' })
  assignedTasksCount: number;

  @ApiProperty({ description: 'Join timestamp' })
  joinedAt: Date;
}
