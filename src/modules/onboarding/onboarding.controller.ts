import { Controller, Post, Get, Body, HttpCode, HttpStatus, BadRequestException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { OnboardingService } from './onboarding.service';
import { CurrentUser, SkipTenantGuard } from '../../common/decorators';
import type { UserPayload } from '../auth/dto/auth.dto';
import {
  SetupTenantDto,
  CreateTeamDto,
  SendInvitesDto,
  OnboardingStatusDto,
  TrialResponseDto,
} from './dto/onboarding.dto';

/**
 * Onboarding Controller
 * Handles multi-step onboarding process
 *
 * Note: All onboarding routes require JWT authentication but skip tenant validation
 * since users are setting up their tenant during this process.
 * Uses @SkipTenantGuard() to bypass TenantGuard while keeping JwtAuthGuard active.
 */
@ApiTags('Onboarding')
@Controller('onboarding')
@ApiBearerAuth()
export class OnboardingController {
  constructor(private readonly service: OnboardingService) {}

  /**
   * Step 1: Setup organization details (REQUIRED)
   */
  @SkipTenantGuard()
  @Post('tenant')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Setup organization details',
    description: 'First step of onboarding - configure tenant information. Required step.',
  })
  @ApiResponse({
    status: 200,
    description: 'Tenant updated successfully',
  })
  @ApiResponse({
    status: 400,
    description: 'Onboarding already completed',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized',
  })
  async setupTenant(@CurrentUser() user: UserPayload, @Body() dto: SetupTenantDto) {
    // Ensure user doesn't already have a tenant
    if (user.tenantId) {
      throw new BadRequestException('Company has already initiated.');
    }
    return this.service.setupTenant(user.id, dto);
  }

  /**
   * Step 2: Create initial team (OPTIONAL)
   */
  @Post('team')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create initial team',
    description: 'Second step of onboarding - create a team (optional). User will be added as team lead automatically.',
  })
  @ApiResponse({
    status: 201,
    description: 'Team created successfully',
  })
  @ApiResponse({
    status: 400,
    description: 'Onboarding already completed or validation error',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized',
  })
  async createTeam(@CurrentUser() user: UserPayload, @Body() dto: CreateTeamDto) {
    if (!user.tenantId) {
      throw new BadRequestException('You must complete step 1 (Setup Organization) before creating a team');
    }
    return this.service.createInitialTeam(user, dto);
  }

  /**
   * Step 3: Invite team members (OPTIONAL)
   */
  @Post('invite')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Invite team members',
    description:
      'Third step of onboarding - invite members via email (optional). Can be associated with a team if created in step 2.',
  })
  @ApiResponse({
    status: 200,
    description: 'Invites sent successfully',
  })
  @ApiResponse({
    status: 400,
    description: 'Onboarding already completed or validation error',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized',
  })
  async inviteMembers(@CurrentUser() user: UserPayload, @Body() dto: SendInvitesDto) {
    if (!user.tenantId) {
      throw new BadRequestException('You must complete step 1 (Setup Organization) before inviting members');
    }
    return this.service.inviteMembers(user, dto);
  }

  /**
   * Step 4: Start free trial (REQUIRED - marks onboarding complete)
   */
  @Post('start-trial')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start free trial',
    description: 'Final step - starts 30-day trial and marks onboarding as complete. Required step.',
  })
  @ApiResponse({
    status: 200,
    description: 'Trial started successfully',
    type: TrialResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Onboarding already completed',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized',
  })
  async startTrial(@CurrentUser() user: UserPayload): Promise<TrialResponseDto> {
    if (!user.tenantId) {
      throw new BadRequestException('You must complete step 1 (Setup Organization) before starting trial');
    }
    return this.service.startTrial(user.tenantId);
  }

  /**
   * Get onboarding progress status
   */
  @SkipTenantGuard()
  @Get('status')
  @ApiOperation({
    summary: 'Get onboarding status',
    description: 'Check which onboarding steps have been completed',
  })
  @ApiResponse({
    status: 200,
    description: 'Onboarding status retrieved successfully',
    type: OnboardingStatusDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized',
  })
  async getStatus(@CurrentUser() user: UserPayload): Promise<OnboardingStatusDto> {
    if (!user.tenantId) {
      // If no tenant, return empty/incomplete status
      return {
        completed: false,
        steps: {
          tenantSetup: false,
          teamCreated: false,
          invitesSent: false,
          trialStarted: false,
        },
      };
    }
    return this.service.getOnboardingStatus(user.tenantId);
  }
}
