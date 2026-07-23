import { Injectable, Inject, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { eq, and, isNull, inArray } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { invites, Invite } from './schema/invite.schema';
import { users } from '../../schema';
import { teams } from '../team/schema/team.schema';
import {
  CreateInviteDto,
  InviteStatusResponseDto,
  InviteResponseDto,
  InviteUserDto,
  InviteTeamDto,
} from './dto/invite.dto';
import { UserRole } from '../user/dto/user.dto';
import { randomBytes } from 'crypto';
import { MailerService } from '../mailer/mailer.service';
import { TenantService } from '../tenant/tenant.service';
import { TeamService } from '../team/team.service';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';
import { TeamMemberRole } from '../team/dto/team.dto';
import { InviteStatus, INVITE_CONFIG, RESENDABLE_STATUSES } from './invite.constants';

/**
 * Invite Service
 * Handles invitation creation, acceptance, and management
 */
@Injectable()
export class InviteService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
    private readonly mailerService: MailerService,
    private readonly tenantService: TenantService,
    private readonly teamService: TeamService,
    private readonly workspaceMemberService: WorkspaceMemberService,
  ) {}

  /**
   * Create a new invite
   */
  async create(tenantId: string, inviterId: string, createDto: CreateInviteDto): Promise<Invite> {
    this.logger.log(`Creating invite for ${createDto.email} in tenant: ${tenantId}`);

    // Check if user with this email already exists in the system
    const [existingUser] = await this.db
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(and(eq(users.email, createDto.email), isNull(users.deletedAt)))
      .limit(1);

    // Multi-workspace: a user may be a member of several workspaces, so only block inviting someone
    // who is already an active member of THIS workspace (checked against workspace_members).
    if (existingUser) {
      const membership = await this.workspaceMemberService.getMembership(existingUser.id, tenantId);
      if (membership && membership.status === 'active') {
        throw new ConflictException('This user is already a member of this workspace');
      }
    }

    // Check if there's already a pending invite for this email
    const existing = await this.db
      .select()
      .from(invites)
      .where(
        and(
          eq(invites.tenantId, tenantId),
          eq(invites.email, createDto.email),
          eq(invites.status, InviteStatus.PENDING),
          isNull(invites.deletedAt),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException('An active invitation for this email already exists');
    }

    // Validate team exists if teamId is provided
    let teamName: string | undefined;
    let teamRole: TeamMemberRole | null = null;
    if (createDto.teamId) {
      const team = await this.teamService.findByIdOrFail(createDto.teamId, tenantId);
      teamName = team.name;

      // Validate team role is provided when teamId is specified
      // if (!createDto.teamRole) {
      //   throw new BadRequestException('Team role is required when inviting to a team');
      // }

      // Set default team role if not provided
      teamRole = createDto.teamRole || TeamMemberRole.MEMBER;
    }

    // Set default tenant role if not provided
    const tenantRole = createDto.tenantRole || UserRole.MEMBER;

    // Generate secure token
    const token = this.generateToken();

    // Set expiration (default: 7 days from now)
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + INVITE_CONFIG.EXPIRATION_DAYS);

    const [invite] = await this.db
      .insert(invites)
      .values({
        tenantId,
        email: createDto.email,
        tenantRole,
        teamId: createDto.teamId,
        teamRole,
        inviterId,
        token,
        expiresAt,
        status: InviteStatus.PENDING,
      })
      .returning();

    // Get tenant and inviter information
    const tenant = await this.tenantService.get(tenantId);
    const [inviter] = await this.db.select().from(users).where(eq(users.id, inviterId)).limit(1);

    // Send invitation email
    let emailSent = false;
    try {
      await this.mailerService.sendInvitationEmail(
        createDto.email,
        token,
        inviter?.displayName || 'A team member',
        tenant.name,
        tenantRole,
        expiresAt,
        teamName,
      );
      emailSent = true;
    } catch (error) {
      this.logger.error(`Failed to send invitation email to ${createDto.email}`, error);
      // Don't throw error - invitation is created, email failure shouldn't block
    }

    // Update email tracking if email was sent successfully
    if (emailSent) {
      const [updatedInvite] = await this.db
        .update(invites)
        .set({
          emailSentCount: 1,
          lastEmailSentAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(invites.id, invite.id))
        .returning();

      return updatedInvite;
    }

    return invite;
  }

  /**
   * Generate secure random token
   */
  private generateToken(): string {
    return randomBytes(INVITE_CONFIG.TOKEN_BYTES).toString('hex');
  }

  /**
   * Get all invites for tenant
   */
  async findAll(tenantId: string): Promise<Invite[]> {
    return this.db
      .select()
      .from(invites)
      .where(and(eq(invites.tenantId, tenantId), isNull(invites.deletedAt)));
  }

  /**
   * Get pending invites for tenant
   */
  async findPending(tenantId: string): Promise<Invite[]> {
    return this.db
      .select()
      .from(invites)
      .where(and(eq(invites.tenantId, tenantId), eq(invites.status, InviteStatus.PENDING), isNull(invites.deletedAt)));
  }

  /**
   * Get invite by token
   */
  async findByToken(token: string): Promise<Invite | null> {
    const [invite] = await this.db
      .select()
      .from(invites)
      .where(and(eq(invites.token, token), isNull(invites.deletedAt)))
      .limit(1);

    return invite || null;
  }

  /**
   * Get invitation status (for public endpoint)
   */
  async getInviteStatus(token: string): Promise<InviteStatusResponseDto> {
    const invite = await this.findByToken(token);

    if (!invite) {
      throw new NotFoundException('Invitation not found');
    }

    // Check if expired
    const isExpired = new Date() > invite.expiresAt;
    if (isExpired && invite.status === InviteStatus.PENDING) {
      await this.db
        .update(invites)
        .set({ status: InviteStatus.EXPIRED, updatedAt: new Date() })
        .where(eq(invites.id, invite.id));
      invite.status = InviteStatus.EXPIRED;
    }

    // Get tenant information
    const tenant = await this.tenantService.get(invite.tenantId);

    // Get team information if applicable
    let teamName: string | null = null;
    if (invite.teamId) {
      const team = await this.teamService.findById(invite.teamId, invite.tenantId);
      teamName = team?.name || null;
    }

    const isValid = invite.status === InviteStatus.PENDING && !isExpired;

    return {
      status: invite.status,
      isValid,
      tenantName: tenant.name,
      email: invite.email,
      tenantRole: invite.tenantRole,
      teamName,
      teamRole: invite.teamRole,
      expiresAt: invite.expiresAt,
      message: !isValid ? `Invitation is ${invite.status}` : undefined,
    };
  }

  /**
   * Mark invitation as accepted
   */
  async markAsAccepted(token: string, tx?: DbTransaction): Promise<void> {
    const executor: DbExecutor = tx ?? this.db;
    const invite = await this.findByToken(token);

    if (!invite) {
      throw new NotFoundException('Invitation not found');
    }

    if (invite.status !== InviteStatus.PENDING) {
      throw new BadRequestException(`Invitation is ${invite.status}`);
    }

    if (new Date() > invite.expiresAt) {
      // Mark as expired
      await executor
        .update(invites)
        .set({ status: InviteStatus.EXPIRED, updatedAt: new Date() })
        .where(eq(invites.id, invite.id));
      throw new BadRequestException('Invitation has expired');
    }

    await executor
      .update(invites)
      .set({ status: InviteStatus.ACCEPTED, updatedAt: new Date() })
      .where(eq(invites.id, invite.id));

    this.logger.log(`Invite marked as accepted: ${invite.email}`);
  }

  /**
   * Cancel invitation (update status to cancelled)
   */
  async cancelInvitation(inviteId: string, tenantId: string): Promise<void> {
    const [invite] = await this.db
      .select()
      .from(invites)
      .where(and(eq(invites.id, inviteId), eq(invites.tenantId, tenantId), isNull(invites.deletedAt)))
      .limit(1);

    if (!invite) {
      throw new NotFoundException('Invitation not found');
    }

    if (invite.status !== InviteStatus.PENDING) {
      throw new BadRequestException(`Cannot cancel invitation with status: ${invite.status}`);
    }

    await this.db
      .update(invites)
      .set({ status: InviteStatus.CANCELLED, updatedAt: new Date() })
      .where(eq(invites.id, inviteId));

    this.logger.log(`Invite cancelled: ${inviteId}`);
  }

  /**
   * Resend invitation email
   * Rate limited: cannot resend within 5 minutes of last send
   * Allowed for pending and expired invitations only
   */
  async resendInvitationEmail(inviteId: string, tenantId: string): Promise<Invite> {
    this.logger.log(`Resending invitation email for invite: ${inviteId}`);

    // Fetch invitation
    const [invite] = await this.db
      .select()
      .from(invites)
      .where(and(eq(invites.id, inviteId), eq(invites.tenantId, tenantId), isNull(invites.deletedAt)))
      .limit(1);

    if (!invite) {
      throw new NotFoundException('Invitation not found');
    }

    // Validate invitation status allows resending (pending or expired)
    if (!RESENDABLE_STATUSES.includes(invite.status as any)) {
      throw new BadRequestException(
        `Cannot resend invitation with status: ${invite.status}. Only pending and expired invitations can be resent.`,
      );
    }

    // Rate limiting: check if required time passed since last email
    if (invite.lastEmailSentAt) {
      const rateLimitMs = INVITE_CONFIG.RESEND_RATE_LIMIT_MINUTES * 60 * 1000;
      const timeSinceLastEmail = Date.now() - invite.lastEmailSentAt.getTime();

      if (timeSinceLastEmail < rateLimitMs) {
        const waitTimeSeconds = Math.ceil((rateLimitMs - timeSinceLastEmail) / 1000);
        const waitTimeMinutes = Math.ceil(waitTimeSeconds / 60);
        throw new BadRequestException(
          `Please wait ${waitTimeMinutes} minute ${waitTimeMinutes > 1 ? 's' : ''} before resending the invitation email`,
        );
      }
    }

    // Get tenant and inviter information
    const tenant = await this.tenantService.get(tenantId);
    const [inviter] = await this.db.select().from(users).where(eq(users.id, invite.inviterId)).limit(1);

    // Get team information if applicable
    let teamName: string | undefined;
    if (invite.teamId) {
      const team = await this.teamService.findById(invite.teamId, tenantId);
      teamName = team?.name;
    }

    // Send invitation email
    try {
      await this.mailerService.sendInvitationEmail(
        invite.email,
        invite.token,
        inviter?.displayName || 'A team member',
        tenant.name,
        invite.tenantRole,
        invite.expiresAt,
        teamName,
      );

      // Update email tracking and status on success
      // If invitation was expired, revert it back to pending
      const [updatedInvite] = await this.db
        .update(invites)
        .set({
          status: invite.status === InviteStatus.EXPIRED ? InviteStatus.PENDING : invite.status,
          emailSentCount: (invite.emailSentCount || 0) + 1,
          lastEmailSentAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(invites.id, invite.id))
        .returning();

      this.logger.log(`Invitation email resent successfully to ${invite.email}`);
      return updatedInvite;
    } catch (error) {
      this.logger.error(`Failed to resend invitation email to ${invite.email}`, error);
      throw new BadRequestException('Failed to send invitation email. Please try again later.');
    }
  }

  /**
   * Soft delete invite
   */
  async softDelete(inviteId: string, tenantId: string): Promise<void> {
    const [invite] = await this.db
      .select()
      .from(invites)
      .where(and(eq(invites.id, inviteId), eq(invites.tenantId, tenantId), isNull(invites.deletedAt)))
      .limit(1);

    if (!invite) {
      throw new NotFoundException('Invitation not found');
    }

    await this.db.update(invites).set({ deletedAt: new Date() }).where(eq(invites.id, inviteId));

    this.logger.log(`Invite soft deleted: ${inviteId}`);
  }

  /**
   * Expire old pending invites (cleanup job)
   */
  async expireOldInvites(): Promise<number> {
    const now = new Date();

    const result = await this.db
      .update(invites)
      .set({ status: InviteStatus.EXPIRED, updatedAt: now })
      .where(and(eq(invites.status, InviteStatus.PENDING), isNull(invites.deletedAt)))
      .returning();

    this.logger.log(`Expired ${result.length} old invitations`);
    return result.length;
  }

  // ==================== TRANSFORMATION METHODS ====================

  /**
   * Transform invite to DTO with related objects (single invite)
   */
  async transformToDto(invite: Invite): Promise<InviteResponseDto> {
    // Fetch inviter and team (if applicable) in parallel
    const [inviterData, teamData] = await Promise.all([
      // Fetch inviter
      this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
        })
        .from(users)
        .where(and(eq(users.id, invite.inviterId), isNull(users.deletedAt)))
        .limit(1)
        .then((results) => results[0]),

      // Fetch team if teamId exists
      invite.teamId
        ? this.db
            .select({
              id: teams.id,
              name: teams.name,
              identifier: teams.identifier,
              icon: teams.icon,
            })
            .from(teams)
            .where(and(eq(teams.id, invite.teamId), isNull(teams.deletedAt)))
            .limit(1)
            .then((results) => (results[0] as InviteTeamDto | undefined) || null)
        : Promise.resolve(null as InviteTeamDto | null),
    ]);

    if (!inviterData) {
      throw new NotFoundException('Inviter user not found');
    }

    return {
      id: invite.id,
      email: invite.email,
      tenantRole: invite.tenantRole,
      team: teamData || null,
      teamRole: invite.teamRole,
      inviter: inviterData,
      token: invite.token,
      status: invite.status,
      expiresAt: invite.expiresAt,
      emailSentCount: invite.emailSentCount,
      lastEmailSentAt: invite.lastEmailSentAt,
      createdAt: invite.createdAt,
      updatedAt: invite.updatedAt,
    };
  }

  /**
   * Transform multiple invites to DTOs with related objects (batch optimized)
   */
  async transformManyToDtos(invites: Invite[]): Promise<InviteResponseDto[]> {
    if (invites.length === 0) {
      return [];
    }

    // Collect unique inviter IDs and team IDs
    const inviterIds = [...new Set(invites.map((inv) => inv.inviterId))];
    const teamIds = [...new Set(invites.map((inv) => inv.teamId).filter(Boolean))] as string[];

    // Batch fetch inviters and teams in parallel
    const [invitersData, teamsData] = await Promise.all([
      // Fetch all inviters
      this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
        })
        .from(users)
        .where(and(inArray(users.id, inviterIds), isNull(users.deletedAt))),

      // Fetch all teams (if any)
      teamIds.length > 0
        ? this.db
            .select({
              id: teams.id,
              name: teams.name,
              identifier: teams.identifier,
              icon: teams.icon,
            })
            .from(teams)
            .where(and(inArray(teams.id, teamIds), isNull(teams.deletedAt)))
        : Promise.resolve([] as InviteTeamDto[]),
    ]);

    // Create lookup maps
    const inviterMap = new Map(invitersData.map((u) => [u.id, u]));
    const teamMap = new Map(teamsData.map((t) => [t.id, t]));

    // Transform all invites with cached data
    return invites.map((invite) => {
      const inviterData = inviterMap.get(invite.inviterId);
      if (!inviterData) {
        throw new NotFoundException(`Inviter not found for invite ${invite.id}`);
      }

      return {
        id: invite.id,
        email: invite.email,
        tenantRole: invite.tenantRole,
        team: invite.teamId ? teamMap.get(invite.teamId) || null : null,
        teamRole: invite.teamRole,
        inviter: inviterData,
        token: invite.token,
        status: invite.status,
        expiresAt: invite.expiresAt,
        emailSentCount: invite.emailSentCount,
        lastEmailSentAt: invite.lastEmailSentAt,
        createdAt: invite.createdAt,
        updatedAt: invite.updatedAt,
      };
    });
  }
}
