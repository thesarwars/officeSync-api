import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsEmail,
  IsOptional,
  IsArray,
  IsUUID,
  IsBoolean,
  MinLength,
  ArrayMinSize,
  IsEnum,
} from 'class-validator';
import { CreateTeamDto } from '../../team/dto/team.dto';
import { UserRole } from '../../user/dto/user.dto';

/**
 * Step 1: Setup Tenant DTO
 */
export class SetupTenantDto {
  @ApiProperty({
    description: 'Organization name',
    example: 'Acme Corporation',
  })
  @IsString()
  @MinLength(1)
  name: string;

  @ApiPropertyOptional({
    description: 'Type of company',
    example: 'Technology',
  })
  @IsString()
  @IsOptional()
  companyType?: string;

  @ApiPropertyOptional({
    description: 'Team size range',
    example: '10-50',
  })
  @IsString()
  @IsOptional()
  teamSize?: string;
}

/**
 * Step 2: Create Team DTO
 * Re-exported from team module for consistency
 */
export { CreateTeamDto };

/**
 * Invitee DTO for Step 3
 */
export class InviteeDto {
  @ApiProperty({
    description: 'Email address of the invitee',
    example: 'john@example.com',
    type: String,
  })
  @IsEmail()
  email: string;

  @ApiProperty({
    description: 'User role for the invitee',
    enum: UserRole,
    default: UserRole.MEMBER,
  })
  @IsEnum(UserRole)
  tenantRole?: UserRole;
}

/**
 * Step 3: Send Invites DTO
 */
export class SendInvitesDto {
  @ApiProperty({
    description: 'List of invitees',
    type: [InviteeDto],
    example: [
      { email: 'john@example.com', tenantRole: UserRole.MEMBER },
      { email: 'jane@example.com', tenantRole: UserRole.ADMIN },
    ],
  })
  @IsArray()
  @ArrayMinSize(1)
  invitees: InviteeDto[];

  @ApiPropertyOptional({
    description: 'Optional team ID to associate invites with. Include team ID only if a team was created in step 2.',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsUUID()
  @IsOptional()
  teamId?: string;
}

/**
 * Onboarding Status Response
 */
export class OnboardingStatusDto {
  @ApiProperty({
    description: 'Whether onboarding is fully completed',
    example: false,
  })
  @IsBoolean()
  completed: boolean;

  @ApiProperty({
    description: 'Individual step completion status',
    example: {
      tenantSetup: true,
      teamCreated: false,
      invitesSent: false,
      trialStarted: false,
    },
  })
  steps: {
    tenantSetup: boolean;
    teamCreated: boolean;
    invitesSent: boolean;
    trialStarted: boolean;
  };
}

/**
 * Minimal tenant info returned after setup
 */
export class SetupTenantInfoDto {
  @ApiProperty({ description: 'Tenant UUID', example: '550e8400-e29b-41d4-a716-446655440000' })
  @IsUUID()
  id: string;

  @ApiProperty({ description: 'Organization name', example: 'Acme Corporation' })
  @IsString()
  name: string;

  @ApiPropertyOptional({ description: 'Type of company', example: 'Technology' })
  @IsString()
  @IsOptional()
  companyType?: string | null;

  @ApiPropertyOptional({ description: 'Team size range', example: '10-50' })
  @IsString()
  @IsOptional()
  teamSize?: string | null;
}

/**
 * Setup Tenant Response DTO
 * Returns tenant summary along with fresh JWT tokens containing the new tenantId
 */
export class SetupTenantResponseDto {
  @ApiProperty({ description: 'Created tenant details', type: SetupTenantInfoDto })
  tenant: SetupTenantInfoDto;

  @ApiProperty({ description: 'Fresh JWT access token containing the new tenantId' })
  @IsString()
  accessToken: string;

  @ApiProperty({ description: 'Fresh JWT refresh token containing the new tenantId' })
  @IsString()
  refreshToken: string;

  @ApiProperty({ description: 'Token expiration time in seconds' })
  expiresIn: number;
}

/**
 * Response for the final onboarding step.
 *
 * Was `TrialResponseDto`, and carried a `trialEndsAt`. The trial plan has been
 * removed: the final step now provisions the Free plan, which has no end date, so
 * there is nothing for that field to hold. The route keeps its `/start-trial` path
 * for the client's sake — only the payload changed, and no client ever read the
 * dropped field.
 */
export class FinishOnboardingResponseDto {
  @ApiProperty({
    description: 'Whether onboarding was completed successfully',
    example: true,
  })
  @IsBoolean()
  success: boolean;

  @ApiProperty({
    description: 'The plan code the workspace was provisioned on',
    example: 'free',
  })
  @IsString()
  planCode: string;

  @ApiProperty({
    description: 'Subscription ID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsUUID()
  subscriptionId: string;
}
