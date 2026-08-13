import { Controller, Post, Get, Body, HttpCode, HttpStatus, BadRequestException, Logger } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { OnboardingService } from './onboarding.service';
import { AuthService } from '../auth/auth.service';
import { UserService } from '../user/user.service';
import { CurrentUser, SkipTenantGuard } from '../../common/decorators';
import type { UserPayload } from '../auth/dto/auth.dto';
import {
  SetupTenantDto,
  SetupTenantResponseDto,
  CreateTeamDto,
  SendInvitesDto,
  OnboardingStatusDto,
  FinishOnboardingResponseDto,
} from './dto/onboarding.dto';

/**
 * Onboarding Controller
 * Handles multi-step onboarding process
 *
 * Note: All onboarding routes require JWT authentication but skip tenant validation
 * since users are setting up their tenant during this process.
 * Uses @SkipTenantGuard() to bypass TenantGuard while keeping JwtAuthGuard active.
 *
 * Because the JWT issued at signup has tenantId=null, steps 2-4 and getStatus
 * resolve the tenantId from the database when missing from the token.
 */
@ApiTags('Onboarding')
@Controller('onboarding')
@ApiBearerAuth()
export class OnboardingController {
  private readonly logger = new Logger(OnboardingController.name);

  constructor(
    private readonly service: OnboardingService,
    private readonly authService: AuthService,
    private readonly userService: UserService,
  ) {}

  /**
   * Resolve tenantId from the JWT token, falling back to a DB lookup.
   * Returns null if the user genuinely has no tenant yet.
   */
  private async resolveTenantId(user: UserPayload): Promise<string | null> {
    if (user.tenantId) {
      return user.tenantId;
    }
    return this.userService.getUserTenantId(user.id);
  }

  /**
   * Step 1: Setup organization details (REQUIRED)
   * Returns fresh JWT tokens so the client immediately has the new tenantId.
   */
  @SkipTenantGuard()
  @Post('tenant')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Setup organization details',
    description:
      'First step of onboarding - configure tenant information. Returns fresh JWT tokens containing the new tenantId.',
  })
  @ApiResponse({
    status: 200,
    description: 'Tenant created and fresh tokens issued',
    type: SetupTenantResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Onboarding already completed',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized',
  })
  async setupTenant(@CurrentUser() user: UserPayload, @Body() dto: SetupTenantDto): Promise<SetupTenantResponseDto> {
    // Ensure user doesn't already have a tenant (check DB too, not just stale JWT)
    const existingTenantId = await this.resolveTenantId(user);
    if (existingTenantId) {
      throw new BadRequestException('Company has already initiated.');
    }

    const tenant = await this.service.setupTenant(user.id, dto);

    // Issue fresh JWT tokens with the new tenantId baked in
    const tokens = this.authService.generateTokens({
      id: user.id,
      tenantId: tenant.id,
      email: user.email,
      displayName: user.displayName,
      role: 'owner',
      msUserId: user.msUserId,
    });

    return {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        companyType: tenant.companyType,
        teamSize: tenant.teamSize,
      },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
    };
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
    const tenantId = await this.resolveTenantId(user);
    if (!tenantId) {
      throw new BadRequestException('You must complete step 1 (Setup Organization) before creating a team');
    }
    return this.service.createInitialTeam({ ...user, tenantId }, dto);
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
    const tenantId = await this.resolveTenantId(user);
    if (!tenantId) {
      throw new BadRequestException('You must complete step 1 (Setup Organization) before inviting members');
    }
    return this.service.inviteMembers({ ...user, tenantId }, dto);
  }

  /**
   * Step 4: Finish onboarding (REQUIRED — provisions the workspace on Free)
   *
   * The path stays `start-trial`: the client's `/onboarding/start-trial` page, the
   * proxy's onboarding gate, and `getOnboardingRedirectPath` are all keyed on it.
   * The 30-day trial it used to start no longer exists.
   */
  @Post('start-trial')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Finish onboarding',
    description:
      'Final step — provisions the workspace on the Free plan and marks onboarding as complete. Required step. ' +
      'Path retained for client compatibility; no trial is started.',
  })
  @ApiResponse({
    status: 200,
    description: 'Onboarding completed and the workspace provisioned on Free',
    type: FinishOnboardingResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Onboarding already completed',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized',
  })
  async startTrial(@CurrentUser() user: UserPayload): Promise<FinishOnboardingResponseDto> {
    const tenantId = await this.resolveTenantId(user);
    if (!tenantId) {
      throw new BadRequestException('You must complete step 1 (Setup Organization) before finishing onboarding');
    }
    return this.service.startTrial(tenantId);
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
    const tenantId = await this.resolveTenantId(user);

    if (!tenantId) {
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

    return this.service.getOnboardingStatus(tenantId);
  }
}
