import { Injectable, Inject, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { eq, and, isNull, sql } from 'drizzle-orm';
import Redis from 'ioredis';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { REDIS_CONNECTION } from '../../core/queue/queue.module';
import { users, tenants, teams, invites, plans } from '../../schema';
import { TenantService } from '../tenant/tenant.service';
import { UserService } from '../user/user.service';
import { TeamService } from '../team/team.service';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';
import { TeamMemberRole } from '../team/dto/team.dto';
import { InviteService } from '../invite/invite.service';
import { BillingService } from '../billing/billing.service';
import {
  SetupTenantDto,
  CreateTeamDto,
  SendInvitesDto,
  OnboardingStatusDto,
  FinishOnboardingResponseDto,
} from './dto/onboarding.dto';
import type { UserPayload } from '../auth/dto/auth.dto';
import type { Tenant } from '../tenant/schema/tenant.schema';
import type { TeamResponseDto } from '../team/dto/team.dto';
import type { Invite } from '../invite/schema/invite.schema';

/**
 * Onboarding Service
 * Handles multi-step onboarding process
 * Delegates to existing services to avoid code duplication
 */
@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);
  private readonly CACHE_KEY_PREFIX = 'onboarding:status:';
  private readonly CACHE_TTL = 60; // 60 seconds

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    private readonly tenantService: TenantService,
    private readonly userService: UserService,
    private readonly teamService: TeamService,
    private readonly workspaceMemberService: WorkspaceMemberService,
    private readonly inviteService: InviteService,
    private readonly billingService: BillingService,
  ) {}

  /**
   * Step 1: Setup tenant organization details
   * This is the first step of onboarding - creates a new tenant for the user
   * User must not already have a tenant
   */
  async setupTenant(userId: string, dto: SetupTenantDto): Promise<Tenant> {
    this.logger.log(`Setting up tenant for user: ${userId}`);

    // Create new tenant via TenantService
    const tenant = await this.tenantService.create({
      name: dto.name,
      companyType: dto.companyType,
      teamSize: dto.teamSize,
    });

    // Link user to this tenant and set as owner
    // Using direct update since this is a one-time onboarding action
    await this.db
      .update(users)
      .set({
        tenantId: tenant.id,
        role: 'owner',
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));

    // Register the owner in workspace_members so the per-workspace role system (STORY-008) and the
    // active-workspace switch/login-default (STORY-009) work for newly-onboarded users too.
    await this.workspaceMemberService.addMember(tenant.id, userId, 'owner');

    this.logger.log(`Tenant created and linked to user: ${tenant.id}`);

    // Invalidate onboarding status cache
    await this.invalidateStatusCache(tenant.id);

    return tenant;
  }

  /**
   * Step 2: Create initial team (optional)
   * Note: Controller validates that tenantId is not null before calling this
   */
  async createInitialTeam(user: UserPayload, dto: CreateTeamDto): Promise<TeamResponseDto> {
    // Safe: Controller validates tenantId is not null before calling this method
    if (!user.tenantId) {
      throw new BadRequestException('User must have a tenant to create a team');
    }
    const tenantId = user.tenantId;
    this.logger.log(`Creating initial team for tenant: ${tenantId}`);

    // Validate tenant not already onboarded
    await this.validateNotOnboarded(tenantId);

    // Delegate to TeamService to create team
    const team = await this.teamService.create(tenantId, user.id, {
      name: dto.name,
      identifier: dto.identifier,
      icon: dto.icon,
    });

    // Add current user as team lead
    await this.teamService.addMember(team.id, tenantId, user.id, TeamMemberRole.LEAD);

    this.logger.log(`Initial team created: ${team.id}`);

    // Invalidate onboarding status cache
    await this.invalidateStatusCache(tenantId);

    return team;
  }

  /**
   * Step 3: Invite members (optional)
   * Note: Controller validates that tenantId is not null before calling this
   */
  async inviteMembers(user: UserPayload, dto: SendInvitesDto): Promise<Invite[]> {
    // Safe: Controller validates tenantId is not null before calling this method
    if (!user.tenantId) {
      throw new BadRequestException('User must have a tenant to invite members');
    }
    const tenantId = user.tenantId;
    this.logger.log(`Inviting ${dto.invitees.length} members for tenant: ${tenantId}`);

    // Validate tenant not already onboarded
    await this.validateNotOnboarded(tenantId);

    // Delegate to InviteService to create invites
    const invites = await Promise.all(
      dto.invitees.map((invitee) =>
        this.inviteService.create(tenantId, user.id, {
          email: invitee.email,
          tenantRole: invitee.tenantRole,
          teamId: dto.teamId,
        }),
      ),
    );

    this.logger.log(`${invites.length} invites created`);

    // Invalidate onboarding status cache
    await this.invalidateStatusCache(tenantId);

    return invites;
  }

  /**
   * Step 4: FINAL STEP — marks onboarding complete and provisions the workspace.
   *
   * Still called `startTrial`, and still reached at `POST /onboarding/start-trial`,
   * because the client routes and the proxy's onboarding gate are keyed on that
   * path. What it does has changed: there is no trial plan any more, so the
   * workspace is provisioned on **Free** and the tenant goes straight to `active`.
   */
  async startTrial(tenantId: string): Promise<FinishOnboardingResponseDto> {
    this.logger.log(`Completing onboarding for tenant: ${tenantId}`);

    // Validate tenant not already onboarded
    await this.validateNotOnboarded(tenantId);

    // One transaction across all three writes: the tx handle must be passed to
    // each delegate, or they run on their own pooled connections and nothing
    // actually rolls back.
    return this.db.transaction(async (tx) => {
      // 1. Mark tenant as onboarded (status: active)
      await this.tenantService.markAsOnboarded(tenantId, undefined, tx);

      // 2. Provision the Free subscription
      const subscription = await this.billingService.createDefaultSubscription(tenantId, tx);

      // 3. Create default tenant preferences
      await this.tenantService.createDefaultPreferences(tenantId, tx);

      // Read the code back off the provisioned plan rather than assuming 'free':
      // createDefaultSubscription returns any pre-existing subscription untouched, so
      // reporting a hardcoded 'free' could tell a workspace it was downgraded when it
      // was not.
      const [plan] = await tx.select({ code: plans.code }).from(plans).where(eq(plans.id, subscription.planId));

      this.logger.log(`Onboarding completed for tenant: ${tenantId}`);

      return {
        success: true,
        planCode: plan?.code ?? 'free',
        subscriptionId: subscription.id,
      };
    });
  }

  /**
   * Get onboarding progress status (cached in Redis)
   */
  async getOnboardingStatus(tenantId: string): Promise<OnboardingStatusDto> {
    // Check Redis cache first
    const cacheKey = `${this.CACHE_KEY_PREFIX}${tenantId}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as OnboardingStatusDto;
    }

    const tenant = await this.db.query.tenants.findFirst({
      where: eq(tenants.id, tenantId),
    });

    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }

    // Check if steps are completed
    const hasTenantSetup = Boolean(tenant.companyType);

    const [teamCount] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(teams)
      .where(and(eq(teams.tenantId, tenantId), isNull(teams.deletedAt)));
    const hasTeam = Number(teamCount.count) > 0;

    const [inviteCount] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(invites)
      .where(eq(invites.tenantId, tenantId));
    const hasInvites = Number(inviteCount.count) > 0;

    const status: OnboardingStatusDto = {
      completed: tenant.onboarded,
      steps: {
        tenantSetup: hasTenantSetup,
        teamCreated: hasTeam,
        invitesSent: hasInvites,
        trialStarted: tenant.onboarded,
      },
    };

    // Cache the result
    await this.redis.setex(cacheKey, this.CACHE_TTL, JSON.stringify(status));

    return status;
  }

  /**
   * Helper: Validate tenant is not already onboarded
   */
  private async validateNotOnboarded(tenantId: string): Promise<void> {
    const tenant = await this.db.query.tenants.findFirst({
      where: eq(tenants.id, tenantId),
    });

    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }

    if (tenant.onboarded) {
      throw new BadRequestException('Onboarding already completed. Cannot modify onboarding steps.');
    }
  }

  /**
   * Invalidate cached onboarding status for a tenant
   */
  private async invalidateStatusCache(tenantId: string): Promise<void> {
    const cacheKey = `${this.CACHE_KEY_PREFIX}${tenantId}`;
    await this.redis.del(cacheKey);
  }
}
