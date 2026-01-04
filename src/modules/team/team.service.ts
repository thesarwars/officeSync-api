import { Injectable, Inject, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { eq, and, isNull, inArray, or, sql } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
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
   */
  async findAll(tenantId: string): Promise<TeamResponseDto[]> {
    const allTeams = await this.db
      .select()
      .from(teams)
      .where(and(eq(teams.tenantId, tenantId), isNull(teams.deletedAt)));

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
    const [
      usersData,
      projectCounts,
      taskCounts,
    ] = await Promise.all([
      // Fetch all users
      this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
        })
        .from(users)
        .where(and(inArray(users.id, userIds), isNull(users.deletedAt))),
      
      // Count projects per user (assignees or lead)
      this.db
        .select({
          userId: sql<string>`unnest(${projects.assignees})`.as('user_id'),
          count: sql<number>`count(*)::int`,
        })
        .from(projects)
        .where(
          and(
            sql`${projects.assignees} && ARRAY[${sql.join(userIds.map(id => sql`${id}::uuid`), sql`, `)}]`,
            isNull(projects.deletedAt)
          )
        )
        .groupBy(sql`unnest(${projects.assignees})`)
        .then(results => {
          // Also count projects where user is lead
          return this.db
            .select({
              userId: projects.leadId,
              count: sql<number>`count(*)::int`,
            })
            .from(projects)
            .where(
              and(
                inArray(projects.leadId, userIds),
                isNull(projects.deletedAt)
              )
            )
            .groupBy(projects.leadId)
            .then(leadCounts => {
              // Merge assignee counts and lead counts
              const countMap = new Map<string, number>();
              results.forEach(r => countMap.set(r.userId, (countMap.get(r.userId) || 0) + r.count));
              leadCounts.forEach(r => countMap.set(r.userId!, (countMap.get(r.userId!) || 0) + r.count));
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
            sql`${tasks.assignees} && ARRAY[${sql.join(userIds.map(id => sql`${id}::uuid`), sql`, `)}]`,
            isNull(tasks.deletedAt)
          )
        )
        .groupBy(sql`unnest(${tasks.assignees})`)
        .then(results => new Map(results.map(r => [r.userId, r.count]))),
    ]);

    const userMap = new Map(usersData.map((u) => [u.id, u]));

    // Transform members with all cached data
    return members.map((member) => ({
      id: member.id,
      user: userMap.get(member.userId)!,
      role: member.role,
      assignedProjectsCount: projectCounts.get(member.userId) || 0,
      assignedTasksCount: taskCounts.get(member.userId) || 0,
      joinedAt: member.joinedAt,
    }));
  }

  /**
   * Add member to team
   */
  async addMember(
    teamId: string,
    tenantId: string,
    userId: string,
    role: TeamMemberRole = TeamMemberRole.MEMBER,
  ): Promise<TeamMemberResponseDto> {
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
    const [
      [creatorData],
      [memberCountResult],
      [projectCountResult],
      [taskCountResult],
    ] = await Promise.all([
      // Fetch creator
      this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
        })
        .from(users)
        .where(and(eq(users.id, team.createdBy), isNull(users.deletedAt)))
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

    if (!creatorData) {
      throw new NotFoundException('Team creator not found');
    }

    return {
      id: team.id,
      name: team.name,
      identifier: team.identifier,
      icon: team.icon,
      creator: creatorData,
      memberCount: memberCountResult?.count || 0,
      projectCount: projectCountResult?.count || 0,
      taskCount: taskCountResult?.count || 0,
      createdAt: team.createdAt,
      updatedAt: team.updatedAt,
    };
  }

  /**
   * Transform team member to DTO with related objects and assignment counts
   */
  private async transformTeamMemberToDto(member: TeamMember): Promise<TeamMemberResponseDto> {
    // Batch fetch: user, assigned project count, assigned task count
    const [
      [userData],
      [projectCountResult],
      [taskCountResult],
    ] = await Promise.all([
      // Fetch user
      this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
        })
        .from(users)
        .where(and(eq(users.id, member.userId), isNull(users.deletedAt)))
        .limit(1),
      
      // Count projects where user is in assignees array or is lead
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(projects)
        .where(
          and(
            or(
              sql`${projects.assignees} @> ARRAY[${member.userId}]::uuid[]`,
              eq(projects.leadId, member.userId)
            ),
            isNull(projects.deletedAt)
          )
        ),
      
      // Count tasks where user is in assignees array
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(tasks)
        .where(
          and(
            sql`${tasks.assignees} @> ARRAY[${member.userId}]::uuid[]`,
            isNull(tasks.deletedAt)
          )
        ),
    ]);

    if (!userData) {
      throw new NotFoundException('Team member user not found');
    }

    return {
      id: member.id,
      user: userData,
      role: member.role,
      assignedProjectsCount: projectCountResult?.count || 0,
      assignedTasksCount: taskCountResult?.count || 0,
      joinedAt: member.joinedAt,
    };
  }
}
