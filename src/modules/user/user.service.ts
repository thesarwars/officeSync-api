import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { eq, and, isNull, inArray, or, sql, ilike, desc, asc } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { users, userPreferences, User, UserPreferences, InsertUser } from './schema/user.schema';
import { UpdateUserDto, UpdateUserPreferencesDto, UserRole, UserResponseDto } from './dto/user.dto';
import { projects } from '../project/schema/project.schema';
import { tasks } from '../task/schema/task.schema';
import { teamMembers, teams } from '../team/schema/team.schema';
import { WorkspaceMemberService, type WorkspaceUserRow } from '../workspace/workspace-member.service';
import type { WorkspaceMember } from '../workspace/schema/workspace-member.schema';
import { EntitlementsService } from '../billing/entitlements.service';

/**
 * A user as seen from inside one workspace.
 *
 * `role` is their `workspace_members` role there (not the legacy `users.role`,
 * which is global and meaningless once a user belongs to several workspaces),
 * `tenantId` is the workspace being viewed, and `deletedAt` means "archived
 * from this workspace" — removing a member no longer touches their account.
 */
export type WorkspaceScopedUser = Omit<User, 'role' | 'tenantId'> & {
  role: WorkspaceMember['role'];
  /** The workspace this view is taken from — always set, unlike `users.tenant_id`. */
  tenantId: string;
};

/**
 * User Service
 * Handles all user-related business logic
 * Member reads/writes are scoped by workspace membership, not `users.tenant_id`
 */
@Injectable()
export class UserService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
    private readonly workspaceMemberService: WorkspaceMemberService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** Collapse a (user, membership) pair into the workspace's view of that user. */
  private toWorkspaceScopedUser({ user, membership }: WorkspaceUserRow): WorkspaceScopedUser {
    return {
      ...user,
      tenantId: membership.tenantId,
      role: membership.role,
      deletedAt: membership.status === 'removed' ? (membership.deletedAt ?? membership.updatedAt) : null,
    };
  }

  /**
   * Get user by ID, scoped to a workspace they hold a membership in
   * (including an archived one, so restore can find them).
   */
  async findById(userId: string, tenantId: string): Promise<WorkspaceScopedUser | null> {
    this.logger.log(`Finding user by ID: ${userId} in tenant: ${tenantId}`);

    const row = await this.workspaceMemberService.getWorkspaceUser(userId, tenantId);
    return row ? this.toWorkspaceScopedUser(row) : null;
  }

  /**
   * Get user by ID or throw NotFoundException
   */
  async findByIdOrFail(userId: string, tenantId: string): Promise<WorkspaceScopedUser> {
    const user = await this.findById(userId, tenantId);

    if (!user) {
      throw new NotFoundException(`User with ID ${userId} not found`);
    }

    return user;
  }

  /**
   * Get all members of a workspace, by membership.
   * Supports optional archive filters (deletedOnly, includeDeleted), where
   * "archived" means removed from this workspace — not a deleted account.
   */
  async findAll(
    tenantId: string,
    options?: { deletedOnly?: boolean; includeDeleted?: boolean },
  ): Promise<WorkspaceScopedUser[]> {
    this.logger.log(`Finding all users in tenant: ${tenantId}`);

    const statuses: WorkspaceMember['status'][] = options?.deletedOnly
      ? ['removed']
      : options?.includeDeleted
        ? ['active', 'removed']
        : ['active'];

    const rows = await this.workspaceMemberService.listWorkspaceUsers(tenantId, statuses);
    return rows.map((row) => this.toWorkspaceScopedUser(row));
  }

  /**
   * Get user with preferences
   */
  async findWithPreferences(
    userId: string,
    tenantId: string,
  ): Promise<{
    user: WorkspaceScopedUser;
    preferences: UserPreferences | null;
  }> {
    this.logger.log(`Finding user with preferences: ${userId} in tenant: ${tenantId}`);

    const user = await this.findByIdOrFail(userId, tenantId);

    const [preferences] = await this.db
      .select()
      .from(userPreferences)
      .where(and(eq(userPreferences.userId, userId), isNull(userPreferences.deletedAt)))
      .limit(1);

    return {
      user,
      preferences: preferences || null,
    };
  }

  /**
   * Update user information
   * Role updates require admin/owner permissions (enforced by controller)
   */
  async update(
    userId: string,
    tenantId: string,
    updateDto: UpdateUserDto,
    currentUserRole: 'owner' | 'admin' | 'manager' | 'member',
  ): Promise<WorkspaceScopedUser> {
    this.logger.log(`Updating user: ${userId} in tenant: ${tenantId}`);

    // Verify the target holds a membership in this workspace
    const target = await this.findByIdOrFail(userId, tenantId);

    // Check if trying to update role without proper permissions
    if (updateDto.role && currentUserRole !== UserRole.OWNER && currentUserRole !== UserRole.ADMIN) {
      throw new ForbiddenException('Only admins and owners can change user roles');
    }

    // A role is held per workspace, so it is written to the membership; the rest
    // of the profile is account-wide and keyed by user id alone.
    const { role, ...profile } = updateDto;

    if (role) {
      // Promoting a guest (0 seats) to a non-guest role consumes a member seat —
      // enforce the plan cap here too, not just at invite-accept (EPIC-03).
      if (target.role === 'guest') {
        await this.entitlements.assertCanCreate(tenantId, 'user');
      }
      await this.workspaceMemberService.setRole(tenantId, userId, role);
    }

    if (Object.keys(profile).length > 0) {
      const [updatedUser] = await this.db
        .update(users)
        .set({ ...profile, updatedAt: new Date() })
        .where(eq(users.id, userId))
        .returning();

      if (!updatedUser) {
        throw new BadRequestException('Failed to update user');
      }
    }

    this.logger.log(`User updated successfully: ${userId}`);
    return this.findByIdOrFail(userId, tenantId);
  }

  /**
   * Update last seen timestamp
   */
  async updateLastSeen(userId: string): Promise<void> {
    this.logger.log(`Updating last seen for user: ${userId}`);

    await this.db.update(users).set({ lastSeenAt: new Date() }).where(eq(users.id, userId));
  }

  /**
   * Update user avatar URL by user ID only (no tenant constraint).
   * Used during authentication flows where tenant may not yet be assigned.
   */
  async updateAvatarById(userId: string, avatarUrl: string): Promise<void> {
    this.logger.log(`Updating avatar for user (by ID): ${userId}`);

    await this.db.update(users).set({ avatarUrl, updatedAt: new Date() }).where(eq(users.id, userId));
  }

  /**
   * Get user preferences (creates default if not exists)
   */
  async getPreferences(userId: string, tenantId: string): Promise<UserPreferences> {
    this.logger.log(`Getting preferences for user: ${userId}`);

    // Verify user exists
    await this.findByIdOrFail(userId, tenantId);

    const [preferences] = await this.db
      .select()
      .from(userPreferences)
      .where(and(eq(userPreferences.userId, userId), isNull(userPreferences.deletedAt)))
      .limit(1);

    // Create default preferences if they don't exist
    if (!preferences) {
      return this.createDefaultPreferences(userId);
    }

    return preferences;
  }

  /**
   * Create default user preferences
   */
  private async createDefaultPreferences(userId: string): Promise<UserPreferences> {
    this.logger.log(`Creating default preferences for user: ${userId}`);

    const defaultNotifications = {
      email: true,
      push: true,
      mentions: true,
      tasks: true,
      calendar: true,
      reminders: true,
      newCommentsOnFiles: true,
      workspacePlanRenewal: true,
    };

    const defaultUISettings = {
      theme: 'system' as const,
      language: 'en',
      dateFormat: 'MM/DD/YYYY',
      timeFormat: '12h' as const,
    };

    const [newPreferences] = await this.db
      .insert(userPreferences)
      .values({
        userId,
        timezone: 'UTC',
        notifications: defaultNotifications,
        uiSettings: defaultUISettings,
      })
      .returning();

    return newPreferences;
  }

  /**
   * Update user preferences
   */
  async updatePreferences(
    userId: string,
    tenantId: string,
    updateDto: UpdateUserPreferencesDto,
  ): Promise<UserPreferences> {
    this.logger.log(`Updating preferences for user: ${userId}`);

    // Ensure user exists and preferences exist
    await this.findByIdOrFail(userId, tenantId);
    const existingPreferences = await this.getPreferences(userId, tenantId);

    const [updatedPreferences] = await this.db
      .update(userPreferences)
      .set({
        ...updateDto,
        updatedAt: new Date(),
      })
      .where(eq(userPreferences.id, existingPreferences.id))
      .returning();

    if (!updatedPreferences) {
      throw new BadRequestException('Failed to update user preferences');
    }

    this.logger.log(`Preferences updated successfully for user: ${userId}`);
    return updatedPreferences;
  }

  /**
   * Archive a member (admin only).
   *
   * Multi-workspace: this revokes their membership of *this* workspace only.
   * Their account, and every other workspace they belong to, are untouched —
   * deleting the `users` row here would lock a member out of their own
   * workspace just because someone else removed them from theirs.
   */
  async softDelete(userId: string, tenantId: string): Promise<void> {
    this.logger.log(`Removing user: ${userId} from tenant: ${tenantId}`);

    const member = await this.findByIdOrFail(userId, tenantId);

    if (member.role === 'owner') {
      throw new ForbiddenException('The workspace owner cannot be removed');
    }

    await this.workspaceMemberService.removeMember(tenantId, userId);

    this.logger.log(`User removed from workspace: ${userId}`);
  }

  /**
   * Restore an archived member — reactivates their membership of this
   * workspace with their previous role intact.
   */
  async restore(userId: string, tenantId: string): Promise<WorkspaceScopedUser> {
    this.logger.log(`Restoring user: ${userId} in tenant: ${tenantId}`);

    const member = await this.findById(userId, tenantId);

    if (!member) {
      throw new NotFoundException(`Member with ID ${userId} not found`);
    }

    if (!member.deletedAt) {
      throw new ConflictException('Member is already active');
    }

    await this.workspaceMemberService.restoreMember(tenantId, userId);

    this.logger.log(`User restored successfully: ${userId}`);
    return this.findByIdOrFail(userId, tenantId);
  }

  /**
   * Records the workspace the user last activated, so login lands them there
   * next time (STORY-009). Written when a user switches workspaces.
   */
  async setLastActiveWorkspace(userId: string, tenantId: string, tx?: DbTransaction): Promise<void> {
    const executor: DbExecutor = tx ?? this.db;
    await executor
      .update(users)
      .set({ lastActiveWorkspaceId: tenantId, updatedAt: new Date() })
      .where(eq(users.id, userId));
  }

  /**
   * Check if user has specific role
   */
  async hasRole(userId: string, tenantId: string, role: UserRole): Promise<boolean> {
    const user = await this.findByIdOrFail(userId, tenantId);
    return user.role === role;
  }

  /**
   * Check if user is admin or owner
   */
  async isAdminOrOwner(userId: string, tenantId: string): Promise<boolean> {
    const user = await this.findByIdOrFail(userId, tenantId);
    return user.role === UserRole.ADMIN || user.role === UserRole.OWNER;
  }

  // ==================== AUTH-SPECIFIC METHODS ====================

  /**
   * Get user's current tenant ID (system-wide, not tenant-scoped)
   * Used by decorators when JWT token has stale tenant info
   * Returns only the tenant ID or null
   */
  async getUserTenantId(userId: string): Promise<string | null> {
    this.logger.log(`Getting tenant ID for user: ${userId}`);

    const user = await this.db.query.users.findFirst({
      where: and(eq(users.id, userId), isNull(users.deletedAt)),
      columns: {
        tenantId: true,
      },
    });

    return user?.tenantId || null;
  }

  /**
   * Find user by Microsoft User ID (system-wide, not tenant-scoped)
   * Used during authentication to check if user exists
   * Returns user with tenant relation
   */
  async findByMsUserId(msUserId: string): Promise<(User & { tenant?: any }) | null> {
    this.logger.log(`Finding user by MS User ID: ${msUserId}`);

    const user = await this.db.query.users.findFirst({
      where: and(eq(users.msUserId, msUserId), isNull(users.deletedAt)),
      with: {
        tenant: true,
      },
    });

    return user || null;
  }

  /**
   * Find user by email (system-wide, not tenant-scoped)
   * Used during authentication to check if user exists
   * Returns user with tenant relation
   */
  async findByEmail(email: string): Promise<(User & { tenant?: any }) | null> {
    this.logger.log(`Finding user by email: ${email}`);

    const user = await this.db.query.users.findFirst({
      where: and(eq(users.email, email), isNull(users.deletedAt)),
      with: {
        tenant: true,
      },
    });

    return user || null;
  }

  /**
   * Create user from Microsoft profile (used during authentication)
   * If tenantId is provided, user is linked to that tenant
   * If tenantId is null, user is created without tenant (needs onboarding)
   */
  async createFromMsProfile(
    msProfile: {
      id: string;
      displayName: string;
      mail?: string | null;
      userPrincipalName: string;
      givenName?: string;
      surname?: string;
    },
    tenantId: string | null = null,
    role: UserRole = UserRole.OWNER,
    timezone?: string,
    tx?: DbTransaction,
  ): Promise<User> {
    const email = msProfile.mail || msProfile.userPrincipalName;
    const executor: DbExecutor = tx ?? this.db;

    this.logger.log(`Creating user from MS profile: ${email}, tenantId: ${tenantId || 'none'}`);

    const [newUser] = await executor
      .insert(users)
      .values({
        tenantId: tenantId || null,
        msUserId: msProfile.id,
        email,
        displayName: msProfile.displayName,
        role,
        lastSeenAt: new Date(),
      })
      .returning();

    if (!newUser) {
      throw new BadRequestException('Failed to create user');
    }

    // Create default user preferences with timezone on user creation (one-time)
    try {
      await executor.insert(userPreferences).values({
        userId: newUser.id,
        timezone: timezone || 'UTC',
        notifications: {
          email: true,
          push: true,
          mentions: true,
          tasks: true,
          calendar: true,
          reminders: true,
          newCommentsOnFiles: true,
          workspacePlanRenewal: true,
        },
        uiSettings: {
          theme: 'system',
          language: 'en',
          dateFormat: 'MM/DD/YYYY',
          timeFormat: '12h',
        },
      });
      this.logger.log(`Default preferences created for user: ${newUser.id}`);
    } catch (prefError) {
      // Inside a caller's transaction the failed statement has already put the
      // transaction into an aborted state, so swallowing here would only defer
      // the error to a later, more confusing statement. Standalone, this stays
      // non-critical: preferences are lazily created on first access.
      if (tx) throw prefError;
      this.logger.warn(`Failed to create default preferences for user ${newUser.id}: ${prefError}`);
    }

    this.logger.log(`User created successfully: ${newUser.id}`);
    return newUser;
  }

  /**
   * Find a user by email, or create a passwordless (guest) account for it
   * (EPIC-02, STORY-016). New guests have `ms_user_id` null and a legacy
   * `users.role` of 'member' — their guest-ness lives in workspace_members.
   * An existing user (e.g. a member of another workspace) is reused, so a guest
   * invite never creates a duplicate account.
   */
  async findOrCreateGuestByEmail(email: string, tx?: DbTransaction): Promise<User> {
    const executor: DbExecutor = tx ?? this.db;

    const [existing] = await executor
      .select()
      .from(users)
      .where(and(eq(users.email, email), isNull(users.deletedAt)))
      .limit(1);
    if (existing) return existing;

    const displayName = email.split('@')[0];
    const [created] = await executor
      .insert(users)
      .values({ email, displayName, msUserId: null, tenantId: null, role: 'member' })
      .returning();

    if (!created) {
      throw new BadRequestException('Failed to create guest user');
    }
    this.logger.log(`Created guest user ${created.id} for ${email}`);
    return created;
  }

  // ==================== TRANSFORMATION METHODS ====================

  /**
   * Transform user to DTO with assignment counts (single user)
   */
  async transformToDto(user: WorkspaceScopedUser): Promise<UserResponseDto> {
    // Everything below is scoped to the workspace this view is taken from. A
    // member who also belongs to another workspace must not have that
    // workspace's team name/identifier or assignment counts surfaced here.
    const tenantId = user.tenantId;

    const [[projectCountResult], [taskCountResult], teamMembership] = await Promise.all([
      // Count projects where user is in assignees array or is lead
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(projects)
        .where(
          and(
            eq(projects.tenantId, tenantId),
            or(sql`${projects.assignees} @> ARRAY[${user.id}]::uuid[]`, eq(projects.leadId, user.id)),
            isNull(projects.deletedAt),
          ),
        ),

      // Count tasks where user is in assignees array
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(tasks)
        .where(
          and(
            eq(tasks.tenantId, tenantId),
            sql`${tasks.assignees} @> ARRAY[${user.id}]::uuid[]`,
            isNull(tasks.deletedAt),
          ),
        ),

      // Get team membership (include archived teams with isDeleted flag)
      this.db
        .select({
          teamId: teams.id,
          teamName: teams.name,
          identifier: teams.identifier,
          role: teamMembers.role,
          teamDeletedAt: teams.deletedAt,
        })
        .from(teamMembers)
        .innerJoin(teams, and(eq(teamMembers.teamId, teams.id), eq(teams.tenantId, tenantId)))
        .where(and(eq(teamMembers.userId, user.id), isNull(teamMembers.deletedAt)))
        .limit(1),
    ]);

    const team =
      teamMembership.length > 0
        ? {
            teamId: teamMembership[0].teamId,
            teamName: teamMembership[0].teamName,
            identifier: teamMembership[0].identifier,
            role: teamMembership[0].role,
            isDeleted: !!teamMembership[0].teamDeletedAt,
          }
        : null;

    return {
      id: user.id,
      tenantId: user.tenantId,
      msUserId: user.msUserId,
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      role: user.role,
      team,
      assignedProjectsCount: projectCountResult?.count || 0,
      assignedTasksCount: taskCountResult?.count || 0,
      lastSeenAt: user.lastSeenAt,
      isDeleted: !!user.deletedAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      deletedAt: user.deletedAt,
    };
  }

  /**
   * Transform multiple users to DTOs with assignment counts (batch optimized)
   */
  async transformManyToDtos(users: WorkspaceScopedUser[]): Promise<UserResponseDto[]> {
    if (users.length === 0) {
      return [];
    }

    const userIds = users.map((u) => u.id);
    // Every user in the batch is viewed from the same workspace; scope all the
    // aggregates to it so another workspace's teams and counts never bleed in.
    const tenantId = users[0].tenantId;

    // Batch fetch assignment counts for all users
    const [projectCounts, taskCounts] = await Promise.all([
      // Count projects per user (using array operations + GROUP BY)
      this.db
        .select({
          userId: sql<string>`unnest(${projects.assignees})`.as('user_id'),
          count: sql<number>`count(*)::int`,
        })
        .from(projects)
        .where(
          and(
            eq(projects.tenantId, tenantId),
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
            .where(and(eq(projects.tenantId, tenantId), inArray(projects.leadId, userIds), isNull(projects.deletedAt)))
            .groupBy(projects.leadId)
            .then((leadCounts) => {
              // Merge assignee counts and lead counts
              const countMap = new Map<string, number>();
              results.forEach((r) => countMap.set(r.userId, (countMap.get(r.userId) || 0) + r.count));
              leadCounts.forEach((r) => countMap.set(r.userId!, (countMap.get(r.userId!) || 0) + r.count));
              return countMap;
            });
        }),

      // Count tasks per user (using array operations + GROUP BY)
      this.db
        .select({
          userId: sql<string>`unnest(${tasks.assignees})`.as('user_id'),
          count: sql<number>`count(*)::int`,
        })
        .from(tasks)
        .where(
          and(
            eq(tasks.tenantId, tenantId),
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

    // Batch fetch team memberships for all users (include archived teams with isDeleted flag)
    const teamMemberships = await this.db
      .select({
        userId: teamMembers.userId,
        teamId: teams.id,
        teamName: teams.name,
        identifier: teams.identifier,
        role: teamMembers.role,
        teamDeletedAt: teams.deletedAt,
      })
      .from(teamMembers)
      .innerJoin(teams, and(eq(teamMembers.teamId, teams.id), eq(teams.tenantId, tenantId)))
      .where(and(inArray(teamMembers.userId, userIds), isNull(teamMembers.deletedAt)));

    // Build a map of userId -> first team membership
    const teamMap = new Map<
      string,
      { teamId: string; teamName: string; identifier: string; role: 'lead' | 'member'; isDeleted: boolean }
    >();
    for (const tm of teamMemberships) {
      if (!teamMap.has(tm.userId)) {
        teamMap.set(tm.userId, {
          teamId: tm.teamId,
          teamName: tm.teamName,
          identifier: tm.identifier,
          role: tm.role,
          isDeleted: !!tm.teamDeletedAt,
        });
      }
    }

    // Transform all users with cached counts and team info
    return users.map((user) => ({
      id: user.id,
      tenantId: user.tenantId,
      msUserId: user.msUserId,
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      role: user.role,
      team: teamMap.get(user.id) || null,
      assignedProjectsCount: projectCounts.get(user.id) || 0,
      assignedTasksCount: taskCounts.get(user.id) || 0,
      lastSeenAt: user.lastSeenAt,
      isDeleted: !!user.deletedAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      deletedAt: user.deletedAt,
    }));
  }

  /**
   * Get all projects assigned to a user (lead or assignee)
   */
  async getMyProjects(
    userId: string,
    tenantId: string,
    queryParams?: {
      search?: string;
      statusId?: string;
      priority?: string;
      page?: number;
      limit?: number;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    },
  ): Promise<any[]> {
    this.logger.log(`Finding projects for user: ${userId} in tenant: ${tenantId}`);

    // Build where conditions
    const conditions = [
      eq(projects.tenantId, tenantId),
      or(eq(projects.leadId, userId), sql`${projects.assignees} @> ARRAY[${userId}]::uuid[]`),
      isNull(projects.deletedAt),
    ];

    // Add search filter if provided (searches name and identifier)
    if (queryParams?.search) {
      const searchTerm = `%${queryParams.search}%`;
      const searchCondition = or(ilike(projects.name, searchTerm), ilike(projects.identifier, searchTerm));
      if (searchCondition) {
        conditions.push(searchCondition);
      }
    }

    // Add status filter if provided
    if (queryParams?.statusId) {
      conditions.push(eq(projects.statusId, queryParams.statusId));
    }

    // Add priority filter if provided
    if (queryParams?.priority) {
      conditions.push(eq(projects.priority, queryParams.priority as any));
    }

    const whereConditions = and(...conditions);

    // Build query
    let query = this.db.select().from(projects).where(whereConditions);

    // Add sorting if pagination is provided
    if (queryParams && (queryParams.page !== undefined || queryParams.limit !== undefined)) {
      const sortBy = queryParams.sortBy || 'createdAt';
      const sortOrder = queryParams.sortOrder || 'desc';

      // Determine sort column - default to createdAt for any invalid field
      let orderByClause;
      if (sortBy === 'name') {
        orderByClause = sortOrder === 'asc' ? asc(projects.name) : desc(projects.name);
      } else if (sortBy === 'identifier') {
        orderByClause = sortOrder === 'asc' ? asc(projects.identifier) : desc(projects.identifier);
      } else if (sortBy === 'updatedAt') {
        orderByClause = sortOrder === 'asc' ? asc(projects.updatedAt) : desc(projects.updatedAt);
      } else {
        // Default to createdAt
        orderByClause = sortOrder === 'asc' ? asc(projects.createdAt) : desc(projects.createdAt);
      }

      query = query.orderBy(orderByClause) as any;

      // Add pagination
      const page = queryParams.page || 1;
      const limit = Math.min(queryParams.limit || 10, 100); // Max 100 items per page
      const offset = (page - 1) * limit;

      query = query.limit(limit).offset(offset) as any;
    } else {
      // Default sorting by createdAt desc if no pagination
      query = query.orderBy(desc(projects.createdAt)) as any;
    }

    const userProjects = await query;
    return userProjects;
  }

  /**
   * Get all tasks assigned to a user
   */
  async getMyTasks(
    userId: string,
    tenantId: string,
    projectId?: string,
    queryParams?: {
      search?: string;
      statusId?: string;
      priority?: string;
      page?: number;
      limit?: number;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    },
  ): Promise<any[]> {
    this.logger.log(`Finding tasks for user: ${userId} in tenant: ${tenantId}`);

    // Build where conditions
    const conditions = [
      eq(tasks.tenantId, tenantId),
      sql`${tasks.assignees} @> ARRAY[${userId}]::uuid[]`,
      isNull(tasks.deletedAt),
    ];

    // Add project filter if provided
    if (projectId) {
      conditions.push(eq(tasks.projectId, projectId));
    }

    // Add search filter if provided (searches name and taskIdentifier)
    if (queryParams?.search) {
      const searchTerm = `%${queryParams.search}%`;
      const searchCondition = or(ilike(tasks.name, searchTerm), ilike(tasks.taskIdentifier, searchTerm));
      if (searchCondition) {
        conditions.push(searchCondition);
      }
    }

    // Add status filter if provided
    if (queryParams?.statusId) {
      conditions.push(eq(tasks.statusId, queryParams.statusId));
    }

    // Add priority filter if provided
    if (queryParams?.priority) {
      conditions.push(eq(tasks.priority, queryParams.priority as any));
    }

    const whereConditions = and(...conditions);

    // Build query
    let query = this.db.select().from(tasks).where(whereConditions);

    // Add sorting if pagination is provided
    if (queryParams && (queryParams.page !== undefined || queryParams.limit !== undefined)) {
      const sortBy = queryParams.sortBy || 'createdAt';
      const sortOrder = queryParams.sortOrder || 'desc';

      // Determine sort column - default to createdAt for any invalid field
      let orderByClause;
      if (sortBy === 'name') {
        orderByClause = sortOrder === 'asc' ? asc(tasks.name) : desc(tasks.name);
      } else if (sortBy === 'taskIdentifier') {
        orderByClause = sortOrder === 'asc' ? asc(tasks.taskIdentifier) : desc(tasks.taskIdentifier);
      } else if (sortBy === 'updatedAt') {
        orderByClause = sortOrder === 'asc' ? asc(tasks.updatedAt) : desc(tasks.updatedAt);
      } else if (sortBy === 'priority') {
        orderByClause = sortOrder === 'asc' ? asc(tasks.priority) : desc(tasks.priority);
      } else {
        // Default to createdAt
        orderByClause = sortOrder === 'asc' ? asc(tasks.createdAt) : desc(tasks.createdAt);
      }

      query = query.orderBy(orderByClause) as any;

      // Add pagination
      const page = queryParams.page || 1;
      const limit = Math.min(queryParams.limit || 10, 100); // Max 100 items per page
      const offset = (page - 1) * limit;

      query = query.limit(limit).offset(offset) as any;
    } else {
      // Default sorting by createdAt desc if no pagination
      query = query.orderBy(desc(tasks.createdAt)) as any;
    }

    const userTasks = await query;
    return userTasks;
  }
}
