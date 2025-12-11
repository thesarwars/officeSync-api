import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, IsEnum, IsUUID, IsNotEmpty } from 'class-validator';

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
 * Response DTO for team data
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

  @ApiProperty({ description: 'Creator user UUID' })
  createdBy: string;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;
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
 * Response DTO for team member data
 */
export class TeamMemberResponseDto {
  @ApiProperty({ description: 'Team member UUID' })
  id: string;

  @ApiProperty({ description: 'Team UUID' })
  teamId: string;

  @ApiProperty({ description: 'User UUID' })
  userId: string;

  @ApiProperty({ description: 'Team member role', enum: TeamMemberRole })
  role: 'lead' | 'member';

  @ApiProperty({ description: 'Join timestamp' })
  joinedAt: Date;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;
}

/**
 * Response DTO for team with member count
 */
export class TeamWithMembersCountDto extends TeamResponseDto {
  @ApiProperty({ description: 'Number of team members' })
  memberCount: number;
}
