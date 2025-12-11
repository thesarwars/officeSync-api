import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsEmail, IsOptional, IsArray, IsUUID, IsBoolean, MinLength, ArrayMinSize } from 'class-validator';
import { CreateTeamDto } from '../../team/dto/team.dto';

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
 * Step 3: Send Invites DTO
 */
export class SendInvitesDto {
  @ApiProperty({
    description: 'Email addresses to invite',
    example: ['john@example.com', 'jane@example.com'],
    type: [String],
  })
  @IsEmail({}, { each: true })
  @IsArray()
  @ArrayMinSize(1)
  emails: string[];

  @ApiPropertyOptional({
    description: 'Optional team ID to associate invites with',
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
 * Trial Response DTO
 */
export class TrialResponseDto {
  @ApiProperty({
    description: 'Whether trial was started successfully',
    example: true,
  })
  @IsBoolean()
  success: boolean;

  @ApiProperty({
    description: 'Trial end date',
    example: '2025-11-03T10:00:00Z',
  })
  trialEndsAt: Date;

  @ApiProperty({
    description: 'Subscription ID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsUUID()
  subscriptionId: string;
}
