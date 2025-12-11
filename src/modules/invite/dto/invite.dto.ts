import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsEmail, IsOptional, IsUUID, IsNotEmpty, IsEnum } from 'class-validator';
import { UserRole } from '../../user/dto/user.dto';
import { TeamMemberRole } from '../../team/dto/team.dto';
import { InviteStatus } from '../invite.constants';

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
 * Response DTO for invite data
 */
export class InviteResponseDto {
  @ApiProperty({ description: 'Invite UUID' })
  id: string;

  @ApiProperty({ description: 'Invited email address' })
  email: string;

  @ApiProperty({ description: 'Tenant role', enum: UserRole })
  tenantRole: string;

  @ApiPropertyOptional({ description: 'Team UUID' })
  teamId?: string | null;

  @ApiPropertyOptional({ description: 'Team role', enum: TeamMemberRole })
  teamRole?: string | null;

  @ApiProperty({ description: 'Inviter user UUID' })
  inviterId: string;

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
