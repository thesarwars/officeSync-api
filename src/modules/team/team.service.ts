import { Injectable, Inject, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { teams, teamMembers, Team, TeamMember } from './schema/team.schema';
import { CreateTeamDto, UpdateTeamDto, TeamMemberRole } from './dto/team.dto';

/**
 * Team Service
 * Handles team and team membership business logic
 * All queries are tenant-scoped
 */
@Injectable()
export class TeamService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Create a new team
   */
  async create(tenantId: string, createdBy: string, createDto: CreateTeamDto): Promise<Team> {
    this.logger.log(`Creating team in tenant: ${tenantId}`);

    // Check if identifier is unique within tenant
    const existing = await this.db
      .select()
      .from(teams)
      .where(and(eq(teams.tenantId, tenantId), eq(teams.identifier, createDto.identifier), isNull(teams.deletedAt)))
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException(`Team with identifier "${createDto.identifier}" already exists`);
    }

    const [team] = await this.db
      .insert(teams)
      .values({
        ...createDto,
        tenantId,
        createdBy,
      })
      .returning();

    return team;
  }

  /**
   * Get all teams in tenant
   */
  async findAll(tenantId: string): Promise<Team[]> {
    return this.db
      .select()
      .from(teams)
      .where(and(eq(teams.tenantId, tenantId), isNull(teams.deletedAt)));
  }

  /**
   * Get team by ID
   */
  async findById(teamId: string, tenantId: string): Promise<Team | null> {
    const [team] = await this.db
      .select()
      .from(teams)
      .where(and(eq(teams.id, teamId), eq(teams.tenantId, tenantId), isNull(teams.deletedAt)))
      .limit(1);

    return team || null;
  }

  /**
   * Get team by ID or throw
   */
  async findByIdOrFail(teamId: string, tenantId: string): Promise<Team> {
    const team = await this.findById(teamId, tenantId);
    if (!team) {
      throw new NotFoundException(`Team with ID ${teamId} not found`);
    }
    return team;
  }

  /**
   * Update team
   */
  async update(teamId: string, tenantId: string, updateDto: UpdateTeamDto): Promise<Team> {
    await this.findByIdOrFail(teamId, tenantId);

    const [updatedTeam] = await this.db
      .update(teams)
      .set({ ...updateDto, updatedAt: new Date() })
      .where(and(eq(teams.id, teamId), eq(teams.tenantId, tenantId)))
      .returning();

    if (!updatedTeam) {
      throw new BadRequestException('Failed to update team');
    }

    return updatedTeam;
  }

  /**
   * Soft delete team
   */
  async softDelete(teamId: string, tenantId: string): Promise<void> {
    await this.findByIdOrFail(teamId, tenantId);

    await this.db
      .update(teams)
      .set({ deletedAt: new Date() })
      .where(and(eq(teams.id, teamId), eq(teams.tenantId, tenantId)));
  }

  /**
   * Get team members
   */
  async getMembers(teamId: string, tenantId: string): Promise<TeamMember[]> {
    // Verify team exists and belongs to tenant
    await this.findByIdOrFail(teamId, tenantId);

    return this.db
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.deletedAt)));
  }

  /**
   * Add member to team
   */
  async addMember(
    teamId: string,
    tenantId: string,
    userId: string,
    role: TeamMemberRole = TeamMemberRole.MEMBER,
  ): Promise<TeamMember> {
    // Verify team exists
    await this.findByIdOrFail(teamId, tenantId);

    // Check if user is already a member
    const existing = await this.db
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId), isNull(teamMembers.deletedAt)))
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException('User is already a member of this team');
    }

    const [member] = await this.db
      .insert(teamMembers)
      .values({
        teamId,
        userId,
        role: role as 'lead' | 'member',
      })
      .returning();

    return member;
  }

  /**
   * Update team member role
   */
  async updateMemberRole(teamId: string, tenantId: string, userId: string, role: TeamMemberRole): Promise<TeamMember> {
    // Verify team exists
    await this.findByIdOrFail(teamId, tenantId);

    const [updatedMember] = await this.db
      .update(teamMembers)
      .set({ role: role as 'lead' | 'member', updatedAt: new Date() })
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId), isNull(teamMembers.deletedAt)))
      .returning();

    if (!updatedMember) {
      throw new NotFoundException('Team member not found');
    }

    return updatedMember;
  }

  /**
   * Remove member from team
   */
  async removeMember(teamId: string, tenantId: string, userId: string): Promise<void> {
    // Verify team exists
    await this.findByIdOrFail(teamId, tenantId);

    await this.db
      .update(teamMembers)
      .set({ deletedAt: new Date() })
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId), isNull(teamMembers.deletedAt)));
  }
}
