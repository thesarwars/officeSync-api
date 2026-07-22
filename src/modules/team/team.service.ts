import { Injectable, Inject, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { eq, and, isNull, isNotNull, inArray, or, sql } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { teams, teamMembers, Team, TeamMember } from './schema/team.schema';
import {
  CreateTeamDto,
  UpdateTeamDto,
  TeamMemberRole,
  TeamResponseDto,
  TeamMemberResponseDto,
  TeamUserDto,
} from './dto/team.dto';
import { users } from '../user/schema/user.schema';
import { projects } from '../project/schema/project.schema';
import { tasks } from '../task/schema/task.schema';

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
  async create(tenantId: string, createdBy: string, createDto: CreateTeamDto): Promise<TeamResponseDto> {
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

    return this.transformTeamToDto(team);
  }

  /**
   * Get all teams in tenant
   * Supports optional archive filters (deletedOnly, includeDeleted)
   */
  async findAll(
    tenantId: string,
    options?: { deletedOnly?: boolean; includeDeleted?: boolean },
  ): Promise<TeamResponseDto[]> {
    const conditions = [eq(teams.tenantId, tenantId)];

    if (options?.deletedOnly) {
      conditions.push(isNotNull(teams.deletedAt));
    } else if (options?.includeDeleted) {
      // No deletedAt filter — return both active and deleted
    } else {
      conditions.push(isNull(teams.deletedAt));
    }

    const allTeams = await this.db
      .select()
      .from(teams)
      .where(and(...conditions));

    return Promise.all(allTeams.map((team) => this.transformTeamToDto(team)));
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
  async findByIdOrFail(teamId: string, tenantId: string): Promise<TeamResponseDto> {
    const [team] = await this.db
      .select()
      .from(teams)
      .where(and(eq(teams.id, teamId), eq(teams.tenantId, tenantId), isNull(teams.deletedAt)))
      .limit(1);

    if (!team) {
      throw new NotFoundException(`Team with ID ${teamId} not found`);
    }
    return this.transformTeamToDto(team);
  }

  /**
   * Update team
   */
  async update(teamId: string, tenantId: string, updateDto: UpdateTeamDto): Promise<TeamResponseDto> {
    // Verify team exists
    const [existingTeam] = await this.db
      .select()
      .from(teams)
      .where(and(eq(teams.id, teamId), eq(teams.tenantId, tenantId), isNull(teams.deletedAt)))
      .limit(1);

    if (!existingTeam) {
      throw new NotFoundException(`Team with ID ${teamId} not found`);
    }

    const [updatedTeam] = await this.db
      .update(teams)
      .set({ ...updateDto, updatedAt: new Date() })
      .where(and(eq(teams.id, teamId), eq(teams.tenantId, tenantId)))
      .returning();

    if (!updatedTeam) {
      throw new BadRequestException('Failed to update team');
    }

    return this.transformTeamToDto(updatedTeam);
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
   * Restore a soft-deleted team
   * Validates the team exists and is currently archived
   */
  async restore(teamId: string, tenantId: string): Promise<TeamResponseDto> {
    this.logger.log(`Restoring team: ${teamId} in tenant: ${tenantId}`);

    const [team] = await this.db
      .select()
      .from(teams)
      .where(and(eq(teams.id, teamId), eq(teams.tenantId, tenantId)))
      .limit(1);

    if (!team) {
      throw new NotFoundException(`Team with ID ${teamId} not found`);
    }

    if (!team.deletedAt) {
      throw new ConflictException('Team is already active');
    }

    const [restoredTeam] = await this.db
      .update(teams)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(and(eq(teams.id, teamId), eq(teams.tenantId, tenantId)))
      .returning();

    this.logger.log(`Team restored successfully: ${teamId}`);
    return this.transformTeamToDto(restoredTeam);
  }

  /**
   * Get team members
   * Optimized: Batch fetches users and assignment counts for all members
   */
  async getMembers(teamId: string, tenantId: string): Promise<TeamMemberResponseDto[]> {
    // Verify team exists and belongs to tenant
    await this.findByIdOrFail(teamId, tenantId);

    const members = await this.db
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.deletedAt)));

    if (members.length === 0) {
      return [];
    }

    // Collect all user IDs
    const userIds = members.map((m) => m.userId);

    // Batch fetch: users, project assignments, task assignments
    const [usersData, projectCounts, taskCounts] = await Promise.all([
      // Fetch all users (include deleted — show with isDeleted flag)
      this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(inArray(users.id, userIds)),

      // Count projects per user (assignees or lead)
      this.db
        .select({
          userId: sql<string>`unnest(${projects.assignees})`.as('user_id'),
          count: sql<number>`count(*)::int`,
        })
        .from(projects)
        .where(
          and(
            sql`${projects.assignees} && ARRAY[${sql.join(
              userIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )}]`,
            isNull(projects.deletedAt),
          ),
        )
        .groupBy(sql`unnest(${projects.assignees})`)
        .then((results) => {
          // Also count projects where user is lead
          return this.db
            .select({
              userId: projects.leadId,
              count: sql<number>`count(*)::int`,
            })
            .from(projects)
            .where(and(inArray(projects.leadId, userIds), isNull(projects.deletedAt)))
            .groupBy(projects.leadId)
            .then((leadCounts) => {
              // Merge assignee counts and lead counts
              const countMap = new Map<string, number>();
              results.forEach((r) => countMap.set(r.userId, (countMap.get(r.userId) || 0) + r.count));
              leadCounts.forEach((r) => countMap.set(r.userId!, (countMap.get(r.userId!) || 0) + r.count));
              return countMap;
            });
        }),

      // Count tasks per user (assignees)
      this.db
        .select({
          userId: sql<string>`unnest(${tasks.assignees})`.as('user_id'),
          count: sql<number>`count(*)::int`,
        })
        .from(tasks)
        .where(
          and(
            sql`${tasks.assignees} && ARRAY[${sql.join(
              userIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )}]`,
            isNull(tasks.deletedAt),
          ),
        )
        .groupBy(sql`unnest(${tasks.assignees})`)
        .then((results) => new Map(results.map((r) => [r.userId, r.count]))),
    ]);

    const userMap = new Map(usersData.map((u) => [u.id, u]));

    // Transform members with all cached data (include isDeleted flag)
    return members
      .filter((member) => userMap.has(member.userId))
      .map((member) => {
        const user = userMap.get(member.userId)!;
        return {
          id: member.id,
          user: {
            id: user.id,
            displayName: user.displayName,
            email: user.email,
            avatarUrl: user.avatarUrl,
            role: user.role,
            isDeleted: !!user.deletedAt,
          },
          role: member.role,
          assignedProjectsCount: projectCounts.get(member.userId) || 0,
          assignedTasksCount: taskCounts.get(member.userId) || 0,
          joinedAt: member.joinedAt,
        };
      });
  }

  /**
   * Add member to team
   */
  async addMember(
    teamId: string,
    tenantId: string,
    userId: string,
    role: TeamMemberRole = TeamMemberRole.MEMBER,
    tx?: DbTransaction,
  ): Promise<TeamMemberResponseDto> {
    const executor: DbExecutor = tx ?? this.db;

    // Verify team exists
    await this.findByIdOrFail(teamId, tenantId);

    // Check if user is already a member
    const existing = await executor
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId), isNull(teamMembers.deletedAt)))
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException('User is already a member of this team');
    }

    const [member] = await executor
      .insert(teamMembers)
      .values({
        teamId,
        userId,
        role: role as 'lead' | 'member',
      })
      .returning();

    return this.transformTeamMemberToDto(member);
  }

  /**
   * Update team member role
   */
  async updateMemberRole(
    teamId: string,
    tenantId: string,
    userId: string,
    role: TeamMemberRole,
  ): Promise<TeamMemberResponseDto> {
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

    return this.transformTeamMemberToDto(updatedMember);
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

  /**
   * Transform team to DTO with related objects and counts
   */
  private async transformTeamToDto(team: Team): Promise<TeamResponseDto> {
    // Batch fetch: creator, member count, project count, task count
    const [[creatorData], [memberCountResult], [projectCountResult], [taskCountResult]] = await Promise.all([
      // Fetch creator (include deleted users — show with isDeleted flag)
      this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.id, team.createdBy))
        .limit(1),

      // Count team members
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(teamMembers)
        .where(and(eq(teamMembers.teamId, team.id), isNull(teamMembers.deletedAt))),

      // Count projects assigned to this team
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(projects)
        .where(and(eq(projects.teamId, team.id), isNull(projects.deletedAt))),

      // Count tasks assigned to this team
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(tasks)
        .where(and(eq(tasks.teamId, team.id), isNull(tasks.deletedAt))),
    ]);

    const creator = creatorData
      ? {
          id: creatorData.id,
          displayName: creatorData.displayName,
          email: creatorData.email,
          avatarUrl: creatorData.avatarUrl,
          role: creatorData.role,
          isDeleted: !!creatorData.deletedAt,
        }
      : null;

    return {
      id: team.id,
      name: team.name,
      identifier: team.identifier,
      icon: team.icon,
      creator: creator!,
      memberCount: memberCountResult?.count || 0,
      projectCount: projectCountResult?.count || 0,
      taskCount: taskCountResult?.count || 0,
      isDeleted: !!team.deletedAt,
      createdAt: team.createdAt,
      updatedAt: team.updatedAt,
      deletedAt: team.deletedAt,
    };
  }

  /**
   * Transform team member to DTO with related objects and assignment counts
   */
  private async transformTeamMemberToDto(member: TeamMember): Promise<TeamMemberResponseDto> {
    // Batch fetch: user (include deleted), assigned project count, assigned task count
    const [[userData], [projectCountResult], [taskCountResult]] = await Promise.all([
      // Fetch user (include deleted — show with isDeleted flag)
      this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.id, member.userId))
        .limit(1),

      // Count projects where user is in assignees array or is lead
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(projects)
        .where(
          and(
            or(sql`${projects.assignees} @> ARRAY[${member.userId}]::uuid[]`, eq(projects.leadId, member.userId)),
            isNull(projects.deletedAt),
          ),
        ),

      // Count tasks where user is in assignees array
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(tasks)
        .where(and(sql`${tasks.assignees} @> ARRAY[${member.userId}]::uuid[]`, isNull(tasks.deletedAt))),
    ]);

    if (!userData) {
      throw new NotFoundException('Team member user not found');
    }

    return {
      id: member.id,
      user: {
        id: userData.id,
        displayName: userData.displayName,
        email: userData.email,
        avatarUrl: userData.avatarUrl,
        role: userData.role,
        isDeleted: !!userData.deletedAt,
      },
      role: member.role,
      assignedProjectsCount: projectCountResult?.count || 0,
      assignedTasksCount: taskCountResult?.count || 0,
      joinedAt: member.joinedAt,
    };
  }
}
