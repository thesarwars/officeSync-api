import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsEmail, IsOptional, IsUUID, IsNotEmpty, IsEnum, IsIn, IsArray } from 'class-validator';
import { UserRole } from '../../user/dto/user.dto';
import { TeamMemberRole } from '../../team/dto/team.dto';
import { InviteStatus } from '../invite.constants';

/**
 * Nested DTO for user reference in invite
 */
export class InviteUserDto {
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
 * Nested DTO for team reference in invite
 */
export class InviteTeamDto {
  @ApiProperty({ description: 'Team UUID' })
  id: string;

  @ApiProperty({ description: 'Team name' })
  name: string;

  @ApiProperty({ description: 'Team identifier' })
  identifier: string;

  @ApiPropertyOptional({ description: 'Team icon' })
  icon?: string | null;
}

/**
 * Re-export InviteStatus for convenience
 */
export { InviteStatus };

/**
 * DTO for creating an invite
 */
export class CreateInviteDto {
  @ApiProperty({ description: 'Email address to invite' })
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiPropertyOptional({
    description: 'Tenant role for the invited user',
    enum: UserRole,
    default: UserRole.MEMBER,
  })
  @IsOptional()
  @IsEnum(UserRole)
  tenantRole?: UserRole;

  @ApiPropertyOptional({ description: 'Team UUID (optional)' })
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({
    description: 'Team role (required if teamId is provided)',
    enum: TeamMemberRole,
  })
  @IsOptional()
  @IsEnum(TeamMemberRole)
  teamRole?: TeamMemberRole;

  /**
   * Guest invite (EPIC-02). Deliberately NOT part of UserRole/tenantRole:
   * `guest` is a workspace_members role, and STORY-018 restricted the invite
   * role enum. Presence of `role: 'guest'` + `projectIds` provisions a
   * read-only, project-scoped guest instead of a full member.
   */
  @ApiPropertyOptional({ description: "Set to 'guest' to invite a read-only project-scoped guest", enum: ['guest'] })
  @IsOptional()
  @IsIn(['guest'])
  role?: 'guest';

  @ApiPropertyOptional({ description: 'Projects a guest may read (required when role=guest)', type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  projectIds?: string[];
}

/**
 * DTO for accepting an invite
 */
export class AcceptInviteDto {
  @ApiProperty({ description: 'Invitation token' })
  @IsString()
  @IsNotEmpty()
  token: string;
}

/**
 * Response DTO for invite data with related objects
 */
export class InviteResponseDto {
  @ApiProperty({ description: 'Invite UUID' })
  id: string;

  @ApiProperty({ description: 'Invited email address' })
  email: string;

  @ApiProperty({ description: 'Tenant role', enum: UserRole })
  tenantRole: string;

  @ApiPropertyOptional({ description: 'Team', type: InviteTeamDto })
  team?: InviteTeamDto | null;

  @ApiPropertyOptional({ description: 'Team role', enum: TeamMemberRole })
  teamRole?: string | null;

  @ApiProperty({ description: 'Inviter user', type: InviteUserDto })
  inviter: InviteUserDto;

  @ApiProperty({ description: 'Invitation token' })
  token: string;

  @ApiProperty({ description: 'Invite status', enum: InviteStatus })
  status: 'pending' | 'accepted' | 'cancelled' | 'expired';

  @ApiProperty({ description: 'Expiration timestamp' })
  expiresAt: Date;

  @ApiProperty({ description: 'Number of times invitation email was sent' })
  emailSentCount: number;

  @ApiPropertyOptional({ description: 'Last time invitation email was sent' })
  lastEmailSentAt?: Date | null;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;
}

/**
 * Response DTO for invitation status check (public endpoint)
 */
export class InviteStatusResponseDto {
  @ApiProperty({ description: 'Invitation status', enum: InviteStatus })
  status: 'pending' | 'accepted' | 'cancelled' | 'expired';

  @ApiProperty({ description: 'Whether invitation is valid and can be accepted' })
  isValid: boolean;

  @ApiProperty({ description: 'Tenant name' })
  tenantName: string;

  @ApiProperty({ description: 'Invited email address' })
  email: string;

  @ApiProperty({ description: 'Tenant role', enum: UserRole })
  tenantRole: string;

  @ApiPropertyOptional({ description: 'Team name' })
  teamName?: string | null;

  @ApiPropertyOptional({ description: 'Team role', enum: TeamMemberRole })
  teamRole?: string | null;

  @ApiProperty({ description: 'Expiration timestamp' })
  expiresAt: Date;

  @ApiPropertyOptional({ description: 'Error message if invitation is invalid' })
  message?: string;
}
