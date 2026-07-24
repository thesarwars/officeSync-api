import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
  forwardRef,
} from '@nestjs/common';
import { eq, and, isNull, isNotNull, inArray, desc, asc, sql, or, ilike } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbTransaction } from '../../core/db';
import { projects, projectEmails, Project, ProjectEmail } from './schema/project.schema';
import { projectStatuses, projectUpdateTypes, projectLabels } from '../settings/schema/settings.schema';
import { projectLabelToggles } from '../settings/schema/toggles.schema';
import { projectUpdates } from '../content/schema/content.schema';
import { ProjectUpdateResponseDto } from '../content/dto/content.dto';
import {
  ProjectPriority,
  CreateProjectDto,
  UpdateProjectDto,
  LinkEmailDto,
  ProjectResponseDto,
  ProjectUserDto,
  ProjectTeamDto,
  ProjectStatusDto,
  ProjectActiveLabelDto,
  ProjectEmailResponseDto,
  ProjectEmailConversationDto,
  ProjectEmailUserDto,
} from './dto/project.dto';
import { taskSequences, tasks } from '../task/schema/task.schema';
import { users } from '../user/schema/user.schema';
import { teams } from '../team/schema/team.schema';
import { EmailService } from '../email/email.service';
import { FileService } from '../file/file.service';
import { ProjectLabelToggleService } from './services/project-label-toggle.service';
import { NotificationService } from '../notification/notification.service';
import { NotificationType } from '../notification/enums/notification-type.enum';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import { LIST_SAFETY_CEILING } from '../../common/constants/list-limits';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';
import { EntitlementsService } from '../billing/entitlements.service';

interface QueryParams {
  search?: string;
  statusId?: string;
  priority?: string;
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  deletedOnly?: boolean;
  includeDeleted?: boolean;
  /**
   * Guest scoping (EPIC-02): the project ids the caller may see. Set ONLY for a
   * guest (by GuestScopeGuard). `undefined` = not a guest, no restriction; an
   * array = restrict to it; an empty array = a guest with no grants sees nothing
   * (the list fails safe rather than open).
   */
  allowedProjectIds?: string[];
}

/**
 * Project Service
 * Handles all project-related business logic with tenant isolation
 */
@Injectable()
export class ProjectService {
  private readonly logger = new Logger(ProjectService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly emailService: EmailService,
    private readonly fileService: FileService,
    private readonly labelToggleService: ProjectLabelToggleService,
    private readonly notificationService: NotificationService,
    @Inject(forwardRef(() => AppWebSocketGateway)) private readonly wsGateway: AppWebSocketGateway,
    private readonly workspaceMemberService: WorkspaceMemberService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * Create a new project with smart defaults
   * - Auto-generates identifier from name if not provided
   * - Sets default status if not provided
   * - Sets default priority to MEDIUM if not provided
   * - Links email conversation if conversationId provided
   */
  async create(
    tenantId: string,
    userId: string,
    createDto: CreateProjectDto,
    tx?: DbTransaction,
  ): Promise<ProjectResponseDto> {
    this.logger.log(`Creating project for tenant: ${tenantId}`);

    // Plan limit (EPIC-03): block a new project when the workspace is at its cap.
    await this.entitlements.assertCanCreate(tenantId, 'project');

    // Validate assignees and lead are not archived
    await this.validateAssigneesNotArchived(tenantId, createDto.assignees, createDto.leadId);

    // Generate identifier if not provided
    const identifier = createDto.identifier
      ? await this.ensureUniqueIdentifier(tenantId, createDto.identifier)
      : await this.generateIdentifierFromName(tenantId, createDto.name);

    // Get default status if not provided
    let statusId = createDto.statusId || undefined;
    if (!statusId) {
      const defaultStatusId = await this.getDefaultProjectStatusId(tenantId);
      statusId = defaultStatusId || undefined;
    }

    // Set default priority if not provided
    const priority = createDto.priority || ProjectPriority.MEDIUM;

    /**
     * The project row and its task sequence are one unit: a project without a
     * sequence row would leave task numbering to be improvised on first use.
     * The links, labels and notifications that follow stay outside — their
     * failure has never rolled the project back.
     */
    const insertProjectWithSequence = async (t: DbTransaction) => {
      const [created] = await t
        .insert(projects)
        .values({
          tenantId,
          identifier,
          name: createDto.name,
          teamId: createDto.teamId,
          statusId,
          icon: createDto.icon,
          shortSummary: createDto.shortSummary,
          leadId: createDto.leadId,
          assignees: createDto.assignees || [],
          priority,
          budget: createDto.budget,
          description: createDto.description,
          startDate: createDto.startDate,
          endDate: createDto.endDate,
          createdBy: userId,
        })
        .returning();

      if (!created) {
        throw new BadRequestException('Failed to create project');
      }

      // Initialize task sequence for this project
      await t.insert(taskSequences).values({
        projectId: created.id,
        nextTaskNumber: 1,
      });

      return created;
    };

    const project = tx
      ? await insertProjectWithSequence(tx)
      : await this.db.transaction(insertProjectWithSequence);

    // Link email conversation if provided
    if (createDto.conversationId) {
      await this.linkEmail(tenantId, project.id, userId, {
        conversationId: createDto.conversationId,
        subjectSnapshot: createDto.subjectSnapshot,
      });
    }

    // Link files if provided
    if (createDto.fileIds && createDto.fileIds.length > 0) {
      await Promise.all(
        createDto.fileIds.map((fileId) => this.fileService.linkFile(fileId, tenantId, 'project', project.id)),
      );
      this.logger.log(`Linked ${createDto.fileIds.length} file(s) to project: ${project.id}`);
    }

    // Activate labels if provided
    if (createDto.labelIds && createDto.labelIds.length > 0) {
      await this.labelToggleService.activateLabels(tenantId, project.id, createDto.labelIds, userId);
      this.logger.log(`Activated ${createDto.labelIds.length} label(s) for project: ${project.id}`);
    }

    // Send notifications to lead and assignees
    const notificationRecipients: string[] = [];

    // Get actor user object for notifications
    const actor = await this.notificationService.getUserForNotification(userId);

    if (project.leadId && project.leadId !== userId) {
      notificationRecipients.push(project.leadId);
      // Notify project lead
      await this.notificationService.createInternal(tenantId, {
        userId: project.leadId,
        type: NotificationType.PROJECT_LEAD_ASSIGNED,
        payload: {
          projectId: project.id,
          projectName: project.name,
          projectIdentifier: identifier,
          actor,
          message: `${actor.displayName} assigned you as lead for a new project "${project.name}"`,
          timestamp: new Date().toISOString(),
        },
      });
    }

    if (project.assignees && project.assignees.length > 0) {
      const assigneesToNotify = project.assignees.filter((assigneeId) => assigneeId !== userId);
      if (assigneesToNotify.length > 0) {
        notificationRecipients.push(...assigneesToNotify);
        // Notify assignees
        await this.notificationService.createBatch(tenantId, assigneesToNotify, NotificationType.PROJECT_ASSIGNED, {
          projectId: project.id,
          projectName: project.name,
          projectIdentifier: identifier,
          actor,
          message: `${actor.displayName} assigned you to a new project "${project.name}"`,
          timestamp: new Date().toISOString(),
        });
      }
    }

    if (notificationRecipients.length > 0) {
      this.logger.log(`Sent project assignment notifications to ${notificationRecipients.length} user(s)`);
    }

    this.logger.log(`Project created successfully: ${project.id} with identifier: ${identifier}`);
    return this.transformToResponseDto(project);
  }

  /**
   * Find all projects for a tenant (non-deleted)
   * Optionally paginated - if pagination params provided, returns paginated response
   */
  async findAll(tenantId: string, queryParams?: QueryParams): Promise<ProjectResponseDto[]> {
    this.logger.log(`Finding all projects for tenant: ${tenantId}`);

    // Guest scoping: an empty allow-set means "see nothing" — short-circuit so the
    // list can never fail open if a guest holds no grants.
    if (queryParams?.allowedProjectIds !== undefined && queryParams.allowedProjectIds.length === 0) {
      return [];
    }

    // Build where conditions
    const conditions = [eq(projects.tenantId, tenantId)];

    if (queryParams?.allowedProjectIds !== undefined) {
      conditions.push(inArray(projects.id, queryParams.allowedProjectIds));
    }

    // Apply archive filters
    if (queryParams?.deletedOnly) {
      conditions.push(isNotNull(projects.deletedAt));
    } else if (queryParams?.includeDeleted) {
      // No deletedAt filter — return both active and deleted
    } else {
      conditions.push(isNull(projects.deletedAt));
    }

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
      conditions.push(eq(projects.priority, queryParams.priority as ProjectPriority));
    }

    const whereConditions = and(...conditions);

    // If pagination parameters are provided, return paginated response
    if (queryParams && (queryParams.page !== undefined || queryParams.limit !== undefined)) {
      const page = queryParams.page || 1;
      const limit = queryParams.limit || 10;
      const offset = (page - 1) * limit;
      const sortBy = queryParams.sortBy || 'createdAt';
      const sortOrder = queryParams.sortOrder || 'desc';

      // Get total count
      // const [{ count }] = await this.db
      //   .select({ count: sql<number>`count(*)` })
      //   .from(projects)
      //   .where(whereConditions);

      // const total = Number(count);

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

      // Get paginated data
      const allProjects = await this.db
        .select({
          project: projects,
          status: projectStatuses,
          team: teams,
          lead: users,
        })
        .from(projects)
        .leftJoin(projectStatuses, and(eq(projects.statusId, projectStatuses.id), isNull(projectStatuses.deletedAt)))
        .leftJoin(teams, and(eq(projects.teamId, teams.id), isNull(teams.deletedAt)))
        .leftJoin(users, and(eq(projects.leadId, users.id), isNull(users.deletedAt)))
        .where(whereConditions)
        .orderBy(orderByClause)
        .limit(limit)
        .offset(offset);

      return await Promise.all(allProjects.map((row) => this.transformToResponseDto(row.project)));
    }

    // Otherwise, return all projects (no pagination), up to the safety ceiling
    const allProjects = await this.db
      .select({
        project: projects,
        status: projectStatuses,
        team: teams,
        lead: users,
      })
      .from(projects)
      .leftJoin(projectStatuses, and(eq(projects.statusId, projectStatuses.id), isNull(projectStatuses.deletedAt)))
      .leftJoin(teams, and(eq(projects.teamId, teams.id), isNull(teams.deletedAt)))
      .leftJoin(users, and(eq(projects.leadId, users.id), isNull(users.deletedAt)))
      .where(whereConditions)
      .limit(LIST_SAFETY_CEILING);

    if (allProjects.length === LIST_SAFETY_CEILING) {
      this.logger.warn(
        `Project list hit the ${LIST_SAFETY_CEILING}-row safety ceiling for tenant ${tenantId}; ` +
          `the response is truncated. Raise LIST_SAFETY_CEILING or paginate this caller.`,
      );
    }

    // Transform to response DTOs with related objects
    return Promise.all(allProjects.map((row) => this.transformToResponseDto(row.project)));
  }

  /**
   * Find a single project by ID
   */
  async findOne(tenantId: string, projectId: string): Promise<ProjectResponseDto> {
    this.logger.log(`Finding project: ${projectId} for tenant: ${tenantId}`);

    const [result] = await this.db
      .select({
        project: projects,
        status: projectStatuses,
        team: teams,
        lead: users,
      })
      .from(projects)
      .leftJoin(projectStatuses, and(eq(projects.statusId, projectStatuses.id), isNull(projectStatuses.deletedAt)))
      .leftJoin(teams, and(eq(projects.teamId, teams.id), isNull(teams.deletedAt)))
      .leftJoin(users, and(eq(projects.leadId, users.id), isNull(users.deletedAt)))
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId), isNull(projects.deletedAt)))
      .limit(1);

    if (!result?.project) {
      throw new NotFoundException(`Project not found`);
    }

    return this.transformToResponseDto(result.project);
  }

  /**
   * Update a project
   */
  async update(
    tenantId: string,
    projectId: string,
    updateDto: UpdateProjectDto,
    userId: string,
  ): Promise<ProjectResponseDto> {
    this.logger.log(`Updating project: ${projectId} for tenant: ${tenantId}`);

    // Verify project exists and get current state for comparison
    const existingProject = await this.findOne(tenantId, projectId);

    // If identifier is being changed, check uniqueness
    if (updateDto.identifier) {
      const existing = await this.db
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.tenantId, tenantId),
            eq(projects.identifier, updateDto.identifier),
            isNull(projects.deletedAt),
          ),
        )
        .limit(1);

      if (existing.length > 0 && existing[0].id !== projectId) {
        throw new ConflictException(`Project identifier "${updateDto.identifier}" already exists`);
      }
    }

    // Validate new assignees and lead are not archived
    await this.validateAssigneesNotArchived(tenantId, updateDto.assignees, updateDto.leadId);

    // Destructure fileIds and labelIds from updateDto to handle separately
    const { fileIds, labelIds, ...projectUpdateData } = updateDto;

    const [updatedProject] = await this.db
      .update(projects)
      .set({
        ...projectUpdateData,
        updatedBy: userId,
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId))
      .returning();

    if (!updatedProject) {
      throw new BadRequestException('Failed to update project');
    }

    // Link files if provided in update
    if (fileIds && fileIds.length > 0) {
      await Promise.all(fileIds.map((fileId) => this.fileService.linkFile(fileId, tenantId, 'project', projectId)));
      this.logger.log(`Linked ${fileIds.length} file(s) to project: ${projectId}`);
    }

    // Sync labels if provided
    if (labelIds !== undefined) {
      await this.syncLabels(tenantId, projectId, labelIds, userId);
    }

    // Get actor user object for notifications
    const actor = await this.notificationService.getUserForNotification(userId);

    // Send notifications for lead changes
    if (updateDto.leadId && updateDto.leadId !== existingProject.lead?.id && updateDto.leadId !== userId) {
      await this.notificationService.createInternal(tenantId, {
        userId: updateDto.leadId,
        type: NotificationType.PROJECT_LEAD_ASSIGNED,
        payload: {
          projectId: updatedProject.id,
          projectName: updatedProject.name,
          projectIdentifier: updatedProject.identifier,
          actor,
          message: `${actor.displayName} assigned you as lead for project "${updatedProject.name}"`,
        },
      });
    }

    // Send notifications for new assignees
    if (updateDto.assignees) {
      const existingAssigneeIds = existingProject.assignees?.map((a) => a.id) || [];
      const newAssigneeIds = updateDto.assignees.filter(
        (assigneeId) => !existingAssigneeIds.includes(assigneeId) && assigneeId !== userId,
      );
      const removedAssigneeIds = existingAssigneeIds.filter((assigneeId) => !updateDto.assignees!.includes(assigneeId));

      if (newAssigneeIds.length > 0) {
        await this.notificationService.createBatch(tenantId, newAssigneeIds, NotificationType.PROJECT_ASSIGNED, {
          projectId: updatedProject.id,
          projectName: updatedProject.name,
          projectIdentifier: updatedProject.identifier,
          actor,
          message: `${actor.displayName} assigned you to project "${updatedProject.name}"`,
        });
        this.logger.log(`Sent project assignment notifications to ${newAssigneeIds.length} new assignee(s)`);

        // Emit WebSocket event for each new member
        for (const newAssigneeId of newAssigneeIds) {
          this.wsGateway.emitToProject(projectId, 'project:member-added', {
            projectId: updatedProject.id,
            userId: newAssigneeId,
            role: 'assignee',
            actor,
            timestamp: new Date().toISOString(),
          });
        }
      }

      // Send notifications and emit WebSocket events for removed members
      if (removedAssigneeIds.length > 0) {
        const removedIdsExcludingActor = removedAssigneeIds.filter((id) => id !== userId);

        if (removedIdsExcludingActor.length > 0) {
          await this.notificationService.createBatch(
            tenantId,
            removedIdsExcludingActor,
            NotificationType.PROJECT_UNASSIGNED,
            {
              projectId: updatedProject.id,
              projectName: updatedProject.name,
              projectIdentifier: updatedProject.identifier,
              actor,
              message: `${actor.displayName} removed you from project "${updatedProject.name}"`,
            },
          );
          this.logger.log(
            `Sent project unassignment notifications to ${removedIdsExcludingActor.length} removed assignee(s)`,
          );
        }

        for (const removedAssigneeId of removedAssigneeIds) {
          this.wsGateway.emitToProject(projectId, 'project:member-removed', {
            projectId: updatedProject.id,
            userId: removedAssigneeId,
            actor,
            timestamp: new Date().toISOString(),
          });
        }
        this.logger.log(`Removed ${removedAssigneeIds.length} assignee(s) from project`);
      }
    }

    // Track ALL field changes with old/new values
    const changes: string[] = [];
    const changeDetails: Record<string, { from: any; to: any }> = {};

    // Track icon change
    if (updateDto.icon !== undefined && updateDto.icon !== existingProject.icon) {
      changes.push('icon');
      changeDetails.icon = { from: existingProject.icon, to: updateDto.icon };
    }

    // Track name change
    if (updateDto.name && updateDto.name !== existingProject.name) {
      changes.push('name');
      changeDetails.name = { from: existingProject.name, to: updateDto.name };
    }

    // Track identifier change
    if (updateDto.identifier && updateDto.identifier !== existingProject.identifier) {
      changes.push('identifier');
      changeDetails.identifier = { from: existingProject.identifier, to: updateDto.identifier };
    }

    // Track status change
    if (updateDto.statusId && updateDto.statusId !== existingProject.status?.id) {
      changes.push('status');
      // Fetch new status name
      const [newStatus] = await this.db
        .select({ name: projectStatuses.name })
        .from(projectStatuses)
        .where(eq(projectStatuses.id, updateDto.statusId))
        .limit(1);
      changeDetails.status = {
        from: existingProject.status?.name || null,
        to: newStatus?.name || updateDto.statusId,
      };
    }

    // Track priority change
    if (updateDto.priority && updateDto.priority !== existingProject.priority) {
      changes.push('priority');
      changeDetails.priority = { from: existingProject.priority, to: updateDto.priority };
    }

    // Track budget change
    if (updateDto.budget !== undefined && updateDto.budget !== existingProject.budget) {
      changes.push('budget');
      changeDetails.budget = { from: existingProject.budget, to: updateDto.budget };
    }

    // Track shortSummary change
    if (updateDto.shortSummary !== undefined && updateDto.shortSummary !== existingProject.shortSummary) {
      changes.push('shortSummary');
      changeDetails.shortSummary = { from: existingProject.shortSummary, to: updateDto.shortSummary };
    }

    // Track description change
    if (updateDto.description !== undefined && updateDto.description !== existingProject.description) {
      changes.push('description');
      changeDetails.description = { from: existingProject.description, to: updateDto.description };
    }

    // Track startDate change
    if (updateDto.startDate !== undefined && updateDto.startDate !== existingProject.startDate) {
      changes.push('startDate');
      changeDetails.startDate = { from: existingProject.startDate, to: updateDto.startDate };
    }

    // Track endDate change
    if (updateDto.endDate !== undefined && updateDto.endDate !== existingProject.endDate) {
      changes.push('endDate');
      changeDetails.endDate = { from: existingProject.endDate, to: updateDto.endDate };
    }

    // Track teamId change
    if (updateDto.teamId !== undefined && updateDto.teamId !== existingProject.team?.id) {
      changes.push('team');
      // Fetch new team name if teamId is provided (not null)
      let newTeamName: string | null = null;
      if (updateDto.teamId) {
        const [newTeam] = await this.db
          .select({ name: teams.name })
          .from(teams)
          .where(eq(teams.id, updateDto.teamId))
          .limit(1);
        newTeamName = newTeam?.name || updateDto.teamId;
      }
      changeDetails.team = {
        from: existingProject.team?.name || null,
        to: newTeamName,
      };
    }

    // Track leadId change (already handled with notifications above, but track for completeness)
    if (updateDto.leadId !== undefined && updateDto.leadId !== existingProject.lead?.id) {
      changes.push('lead');
      // Fetch new lead displayName if leadId is provided (not null)
      let newLeadName: string | null = null;
      if (updateDto.leadId) {
        const [newLead] = await this.db
          .select({ displayName: users.displayName })
          .from(users)
          .where(eq(users.id, updateDto.leadId))
          .limit(1);
        newLeadName = newLead?.displayName || updateDto.leadId;
      }
      changeDetails.lead = {
        from: existingProject.lead?.displayName || null,
        to: newLeadName,
      };
    }

    // Note: Assignee changes are NOT tracked here — dedicated events
    // (project:member-added / project:member-removed) are already emitted above.
    // Including assignees in the general project:updated event would cause duplicate WS events.

    // Track label changes
    if (labelIds !== undefined) {
      const existingLabelIds = existingProject.activeLabels?.map((l) => l.id) || [];
      const labelsChanged = JSON.stringify([...existingLabelIds].sort()) !== JSON.stringify([...labelIds].sort());

      if (labelsChanged) {
        changes.push('labels');
        changeDetails.labels = {
          from: existingLabelIds,
          to: labelIds,
        };
      }
    }

    // Send notification and emit WebSocket event if ANY changes occurred
    if (changes.length > 0) {
      // Generate contextual message describing the changes
      const message = this.generateProjectUpdateMessage(actor.displayName, updatedProject.name, changes, changeDetails);

      const allMemberIds = [
        ...new Set(
          [existingProject.lead?.id, ...(existingProject.assignees?.map((a) => a.id) || [])].filter(
            (id): id is string => !!id && id !== userId,
          ),
        ),
      ];

      if (allMemberIds.length > 0) {
        await this.notificationService.createBatch(tenantId, allMemberIds, NotificationType.PROJECT_UPDATED, {
          projectId: updatedProject.id,
          projectName: updatedProject.name,
          projectIdentifier: updatedProject.identifier,
          changes,
          changeDetails,
          actor,
          message,
          timestamp: new Date().toISOString(),
        });
        this.logger.log(`Sent project update notifications to ${allMemberIds.length} member(s)`);
      }

      // Emit WebSocket event for project updates with full change tracking
      try {
        this.logger.log(`[WebSocket] Emitting project:updated to room project:${projectId}`);
        this.wsGateway.emitToProject(projectId, 'project:updated', {
          projectId: updatedProject.id,
          changes,
          changeDetails,
          actor,
          timestamp: new Date().toISOString(),
        });
        this.logger.log(`[WebSocket] Successfully emitted project:updated with changes: ${changes.join(', ')}`);
      } catch (error) {
        this.logger.error(`[WebSocket] Failed to emit project:updated: ${error.message}`);
      }
    }

    this.logger.log(`Project updated successfully: ${projectId}`);
    return this.transformToResponseDto(updatedProject);
  }

  /**
   * Soft delete a project
   * Optionally cascade-deletes all tasks in the project
   */
  async remove(tenantId: string, projectId: string, userId: string, deleteTasks?: boolean): Promise<void> {
    this.logger.log(`Soft deleting project: ${projectId} for tenant: ${tenantId}`);

    // Verify project exists
    await this.findOne(tenantId, projectId);

    // Cascade delete tasks if requested
    if (deleteTasks) {
      const projectTasks = await this.db
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.projectId, projectId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)));

      for (const task of projectTasks) {
        await this.db
          .update(tasks)
          .set({ updatedBy: userId, deletedAt: new Date(), updatedAt: new Date() })
          .where(eq(tasks.id, task.id));
      }
      this.logger.log(`Cascade archived ${projectTasks.length} task(s) for project: ${projectId}`);
    }

    await this.db
      .update(projects)
      .set({
        updatedBy: userId,
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId));

    this.logger.log(`Project soft deleted successfully: ${projectId}`);
  }

  /**
   * Restore a soft-deleted project
   * Validates the project exists and is currently archived
   */
  async restore(tenantId: string, projectId: string): Promise<ProjectResponseDto> {
    this.logger.log(`Restoring project: ${projectId} for tenant: ${tenantId}`);

    const [project] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)))
      .limit(1);

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    if (!project.deletedAt) {
      throw new ConflictException('Project is already active');
    }

    // Restoring reactivates a row the usage count didn't see (deletedAt filter),
    // so it must also respect the plan cap — else archive+restore bypasses it.
    await this.entitlements.assertCanCreate(tenantId, 'project');

    const [restoredProject] = await this.db
      .update(projects)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(projects.id, projectId))
      .returning();

    this.logger.log(`Project restored successfully: ${projectId}`);
    return this.transformToResponseDto(restoredProject);
  }

  /**
   * Validate that assignees and lead are not archived users
   * Called during create and update to block new assignments to archived members
   */
  async validateAssigneesNotArchived(tenantId: string, assignees?: string[], leadId?: string): Promise<void> {
    const idsToCheck: string[] = [];
    if (leadId) idsToCheck.push(leadId);
    if (assignees && assignees.length > 0) idsToCheck.push(...assignees);

    if (idsToCheck.length === 0) return;

    // "Archived" is a per-workspace membership state, not a deleted account:
    // checking users.deleted_at here would never fire again.
    const uniqueIds = [...new Set(idsToCheck)];
    const notMembers = await this.workspaceMemberService.findNonActiveMembers(tenantId, uniqueIds);

    if (notMembers.length > 0) {
      throw new BadRequestException('Cannot assign an archived member to a project');
    }
  }

  /**
   * Sync labels for a project (used during project update)
   * Deactivates labels not in the new list and activates new labels
   */
  private async syncLabels(tenantId: string, projectId: string, labelIds: string[], userId: string): Promise<void> {
    this.logger.log(`Syncing labels for project: ${projectId}`);

    // Get currently active labels
    const activeLabels = await this.db
      .select({ labelId: projectLabelToggles.labelId })
      .from(projectLabelToggles)
      .where(
        and(
          eq(projectLabelToggles.projectId, projectId),
          eq(projectLabelToggles.isActive, true),
          isNull(projectLabelToggles.deletedAt),
        ),
      );

    const currentLabelIds = activeLabels.map((l) => l.labelId);
    const newLabelIds = labelIds || [];

    // Determine which labels to deactivate (in current but not in new)
    const labelsToDeactivate = currentLabelIds.filter((id) => !newLabelIds.includes(id));

    // Determine which labels to activate (in new but not in current)
    const labelsToActivate = newLabelIds.filter((id) => !currentLabelIds.includes(id));

    // Deactivate labels that are no longer needed
    if (labelsToDeactivate.length > 0) {
      await this.db
        .update(projectLabelToggles)
        .set({
          isActive: false,
          activeTo: new Date(),
          deactivatedBy: userId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(projectLabelToggles.projectId, projectId),
            inArray(projectLabelToggles.labelId, labelsToDeactivate),
            eq(projectLabelToggles.isActive, true),
            isNull(projectLabelToggles.deletedAt),
          ),
        );
      this.logger.log(`Deactivated ${labelsToDeactivate.length} label(s) for project: ${projectId}`);
    }

    // Activate new labels
    if (labelsToActivate.length > 0) {
      await this.labelToggleService.activateLabels(tenantId, projectId, labelsToActivate, userId);
      this.logger.log(`Activated ${labelsToActivate.length} label(s) for project: ${projectId}`);
    }
  }

  /**
   * Generate project identifier from name
   * Extracts first letter of each word (min 2 chars)
   * Example: "Misc. Tasks" → "MT"
   * Ensures uniqueness by appending number if needed (MT, MT2, MT3, etc.)
   */
  private async generateIdentifierFromName(tenantId: string, name: string): Promise<string> {
    // Extract words and get first letter of each
    const words = name
      .split(/\s+/)
      .map((word) => word.replace(/[^a-zA-Z]/g, '')) // Remove non-letter chars
      .filter((word) => word.length > 0);

    let baseIdentifier = '';
    if (words.length === 0) {
      baseIdentifier = 'PROJ';
    } else if (words.length === 1) {
      // Single word: take first 2 letters
      baseIdentifier = words[0].substring(0, 2).toUpperCase();
    } else {
      // Multiple words: take first letter of each word
      baseIdentifier = words
        .map((word) => word[0])
        .join('')
        .toUpperCase();
    }

    // Ensure minimum 2 characters
    if (baseIdentifier.length < 2) {
      baseIdentifier = baseIdentifier.padEnd(2, 'X');
    }

    return this.ensureUniqueIdentifier(tenantId, baseIdentifier);
  }

  /**
   * Ensure identifier is unique within tenant
   * Appends number if needed (ID, ID2, ID3, etc.)
   */
  private async ensureUniqueIdentifier(tenantId: string, baseIdentifier: string): Promise<string> {
    let identifier = baseIdentifier;
    let suffix = 1;

    while (true) {
      const existing = await this.db
        .select()
        .from(projects)
        .where(and(eq(projects.tenantId, tenantId), eq(projects.identifier, identifier), isNull(projects.deletedAt)))
        .limit(1);

      if (existing.length === 0) {
        return identifier;
      }

      suffix++;
      identifier = `${baseIdentifier}${suffix}`;
    }
  }

  /**
   * Get default project status ID for tenant
   * Returns first project status (by order) or null if none exist
   */
  private async getDefaultProjectStatusId(tenantId: string): Promise<string | null> {
    const [defaultStatus] = await this.db
      .select()
      .from(projectStatuses)
      .where(and(eq(projectStatuses.tenantId, tenantId), isNull(projectStatuses.deletedAt)))
      .orderBy(projectStatuses.order)
      .limit(1);

    return defaultStatus?.id || null;
  }

  /**
   * Generate contextual message for project update notification
   * Example: "John Doe updated project 'Website' - changed status to Completed, priority to high, and budget to $15,000"
   */
  private generateProjectUpdateMessage(
    actorName: string,
    projectName: string,
    changes: string[],
    changeDetails: Record<string, { from: any; to: any }>,
  ): string {
    const changeParts: string[] = [];

    changes.forEach((field) => {
      const detail = changeDetails[field];
      if (!detail) return;

      switch (field) {
        case 'status':
          changeParts.push(`status to ${detail.to}`);
          break;
        case 'priority':
          changeParts.push(`priority to ${detail.to}`);
          break;
        case 'budget':
          if (detail.to !== null) {
            changeParts.push(`budget to $${detail.to.toLocaleString()}`);
          } else {
            changeParts.push('removed budget');
          }
          break;
        case 'name':
          changeParts.push(`name to "${detail.to}"`);
          break;
        case 'startDate':
          changeParts.push(`start date to ${detail.to}`);
          break;
        case 'endDate':
          changeParts.push(`end date to ${detail.to}`);
          break;
        case 'description':
          changeParts.push('description');
          break;
        case 'shortSummary':
          changeParts.push('summary');
          break;
        case 'icon':
          changeParts.push('icon');
          break;
        case 'identifier':
          changeParts.push(`identifier to ${detail.to}`);
          break;
        case 'team':
          changeParts.push(`team to ${detail.to}`);
          break;
        case 'lead':
          changeParts.push(`lead to ${detail.to}`);
          break;
        case 'assignees':
          const addedCount = (detail.to as string[]).filter((id) => !(detail.from as string[]).includes(id)).length;
          const removedCount = (detail.from as string[]).filter((id) => !(detail.to as string[]).includes(id)).length;
          if (addedCount > 0 && removedCount > 0) {
            changeParts.push(`team members (${addedCount} added, ${removedCount} removed)`);
          } else if (addedCount > 0) {
            changeParts.push(`${addedCount} team member${addedCount > 1 ? 's' : ''}`);
          } else if (removedCount > 0) {
            changeParts.push(`removed ${removedCount} team member${removedCount > 1 ? 's' : ''}`);
          }
          break;
        case 'labels':
          const labelsAdded = (detail.to as string[]).filter((id) => !(detail.from as string[]).includes(id)).length;
          const labelsRemoved = (detail.from as string[]).filter((id) => !(detail.to as string[]).includes(id)).length;
          if (labelsAdded > 0 && labelsRemoved > 0) {
            changeParts.push(`labels (${labelsAdded} added, ${labelsRemoved} removed)`);
          } else if (labelsAdded > 0) {
            changeParts.push(`${labelsAdded} label${labelsAdded > 1 ? 's' : ''}`);
          } else if (labelsRemoved > 0) {
            changeParts.push(`removed ${labelsRemoved} label${labelsRemoved > 1 ? 's' : ''}`);
          }
          break;
        default:
          changeParts.push(field);
      }
    });

    if (changeParts.length === 0) {
      return `${actorName} updated project "${projectName}"`;
    }

    if (changeParts.length === 1) {
      return `${actorName} updated project "${projectName}" - changed ${changeParts[0]}`;
    }

    if (changeParts.length === 2) {
      return `${actorName} updated project "${projectName}" - changed ${changeParts[0]} and ${changeParts[1]}`;
    }

    const lastChange = changeParts.pop();
    return `${actorName} updated project "${projectName}" - changed ${changeParts.join(', ')}, and ${lastChange}`;
  }

  /**
   * Link an email conversation to a project
   */
  async linkEmail(
    tenantId: string,
    projectId: string,
    userId: string,
    linkDto: LinkEmailDto,
  ): Promise<ProjectEmailResponseDto> {
    const decodedConvId = decodeURIComponent(linkDto.conversationId);
    this.logger.log(`Linking email ${decodedConvId} to project: ${projectId}`);

    // Verify project exists and belongs to tenant
    await this.findOne(tenantId, projectId);

    // Check if email is already linked
    const existing = await this.db
      .select()
      .from(projectEmails)
      .where(
        and(
          eq(projectEmails.projectId, projectId),
          eq(projectEmails.conversationId, decodedConvId),
          isNull(projectEmails.deletedAt),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException('Email conversation is already linked to this project');
    }

    const [linkedEmail] = await this.db
      .insert(projectEmails)
      .values({
        projectId,
        conversationId: decodedConvId,
        subjectSnapshot: linkDto.subjectSnapshot,
        linkedBy: userId,
      })
      .returning();

    if (!linkedEmail) {
      throw new BadRequestException('Failed to link email');
    }

    this.logger.log(`Email linked successfully to project: ${projectId}`);

    // Transform to DTO with conversation data
    const [transformedEmail] = await this.transformProjectEmailsToDtos([linkedEmail], userId);

    if (!transformedEmail) {
      throw new NotFoundException('Failed to fetch conversation data for linked email');
    }

    return transformedEmail;
  }

  /**
   * Get all linked emails for a project with full conversation data
   */
  async getLinkedEmails(tenantId: string, projectId: string, userId: string): Promise<ProjectEmailResponseDto[]> {
    this.logger.log(`Getting linked emails for project: ${projectId}`);

    // Verify project exists and belongs to tenant
    await this.findOne(tenantId, projectId);

    const linkedEmails = await this.db
      .select()
      .from(projectEmails)
      .where(and(eq(projectEmails.projectId, projectId), isNull(projectEmails.deletedAt)));

    if (linkedEmails.length === 0) {
      return [];
    }

    // Transform to DTOs with conversation data
    return this.transformProjectEmailsToDtos(linkedEmails, userId);
  }

  /**
   * Unlink an email conversation from a project
   */
  async unlinkEmail(tenantId: string, projectId: string, conversationId: string): Promise<void> {
    this.logger.log(`Unlinking email ${conversationId} from project: ${projectId}`);

    // Verify project exists and belongs to tenant
    await this.findOne(tenantId, projectId);

    const [emailLink] = await this.db
      .select()
      .from(projectEmails)
      .where(
        and(
          eq(projectEmails.projectId, projectId),
          eq(projectEmails.conversationId, conversationId),
          isNull(projectEmails.deletedAt),
        ),
      )
      .limit(1);

    if (!emailLink) {
      throw new NotFoundException('Email link not found');
    }

    await this.db
      .update(projectEmails)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(projectEmails.id, emailLink.id));

    this.logger.log(`Email unlinked successfully from project: ${projectId}`);
  }

  /**
   * Transform raw project data to response DTO with related objects
   * Fetches status, team, lead, assignees, and creator in optimized queries
   */
  private async transformToResponseDto(project: Project): Promise<ProjectResponseDto> {
    // Fetch status if statusId exists
    let status: ProjectStatusDto | null = null;
    if (project.statusId) {
      const [statusData] = await this.db
        .select({
          id: projectStatuses.id,
          name: projectStatuses.name,
          color: projectStatuses.color,
          order: projectStatuses.order,
        })
        .from(projectStatuses)
        .where(and(eq(projectStatuses.id, project.statusId), isNull(projectStatuses.deletedAt)))
        .limit(1);
      status = statusData || null;
    }

    // Fetch team if teamId exists (include deleted — show with isDeleted flag)
    let team: ProjectTeamDto | null = null;
    if (project.teamId) {
      const [teamData] = await this.db
        .select({
          id: teams.id,
          name: teams.name,
          identifier: teams.identifier,
          icon: teams.icon,
          deletedAt: teams.deletedAt,
        })
        .from(teams)
        .where(eq(teams.id, project.teamId))
        .limit(1);
      if (teamData) {
        team = {
          id: teamData.id,
          name: teamData.name,
          identifier: teamData.identifier,
          icon: teamData.icon,
          isDeleted: !!teamData.deletedAt,
        };
      }
    }

    // Collect all user IDs (lead + assignees + creator) to fetch counts in batch
    const allUserIds: string[] = [project.createdBy];
    if (project.leadId) allUserIds.push(project.leadId);
    if (project.assignees && project.assignees.length > 0) allUserIds.push(...project.assignees);

    // Batch fetch assignment counts for all users
    let projectCounts = new Map<string, number>();
    let taskCounts = new Map<string, number>();

    if (allUserIds.length > 0) {
      const uniqueUserIds = [...new Set(allUserIds)];

      // Count projects per user (assignees or lead)
      const [projectCountsResult, taskCountsResult] = await Promise.all([
        this.db
          .select({
            userId: sql<string>`unnest(${projects.assignees})`.as('user_id'),
            count: sql<number>`count(*)::int`,
          })
          .from(projects)
          .where(
            and(
              sql`${projects.assignees} && ARRAY[${sql.join(
                uniqueUserIds.map((id) => sql`${id}::uuid`),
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
              .where(and(inArray(projects.leadId, uniqueUserIds), isNull(projects.deletedAt)))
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
                uniqueUserIds.map((id) => sql`${id}::uuid`),
                sql`, `,
              )}]`,
              isNull(tasks.deletedAt),
            ),
          )
          .groupBy(sql`unnest(${tasks.assignees})`)
          .then((results) => new Map(results.map((r) => [r.userId, r.count]))),
      ]);

      projectCounts = projectCountsResult;
      taskCounts = taskCountsResult;
    }

    // Fetch lead if leadId exists (include deleted — show with isDeleted flag)
    let lead: ProjectUserDto | null = null;
    if (project.leadId) {
      const [leadData] = await this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.id, project.leadId))
        .limit(1);
      if (leadData) {
        lead = {
          id: leadData.id,
          displayName: leadData.displayName,
          email: leadData.email,
          avatarUrl: leadData.avatarUrl,
          role: leadData.role,
          assignedProjectsCount: projectCounts.get(leadData.id) || 0,
          assignedTasksCount: taskCounts.get(leadData.id) || 0,
          isDeleted: !!leadData.deletedAt,
        };
      }
    }

    // Fetch assignees (include deleted — show with isDeleted flag)
    let assigneesList: ProjectUserDto[] = [];
    if (project.assignees && project.assignees.length > 0) {
      const assigneesData = await this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(inArray(users.id, project.assignees));
      assigneesList = assigneesData.map((assignee) => ({
        id: assignee.id,
        displayName: assignee.displayName,
        email: assignee.email,
        avatarUrl: assignee.avatarUrl,
        role: assignee.role,
        assignedProjectsCount: projectCounts.get(assignee.id) || 0,
        assignedTasksCount: taskCounts.get(assignee.id) || 0,
        isDeleted: !!assignee.deletedAt,
      }));
    }

    // Fetch creator (include deleted — gracefully handle)
    const [creatorData] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.id, project.createdBy))
      .limit(1);

    const creator: ProjectUserDto | null = creatorData
      ? {
          id: creatorData.id,
          displayName: creatorData.displayName,
          email: creatorData.email,
          avatarUrl: creatorData.avatarUrl,
          role: creatorData.role,
          assignedProjectsCount: projectCounts.get(creatorData.id) || 0,
          assignedTasksCount: taskCounts.get(creatorData.id) || 0,
          isDeleted: !!creatorData.deletedAt,
        }
      : null;

    // Fetch active labels with full details
    const activeLabelData = await this.db
      .select({
        id: projectLabels.id,
        name: projectLabels.name,
        icon: projectLabels.icon,
        color: projectLabels.color,
        activeFrom: projectLabelToggles.activeFrom,
      })
      .from(projectLabelToggles)
      .innerJoin(projectLabels, eq(projectLabelToggles.labelId, projectLabels.id))
      .where(
        and(
          eq(projectLabelToggles.projectId, project.id),
          eq(projectLabelToggles.isActive, true),
          isNull(projectLabelToggles.deletedAt),
          isNull(projectLabels.deletedAt),
        ),
      );
    const activeLabels: ProjectActiveLabelDto[] = activeLabelData;

    // Fetch task count for this project
    const [taskCountResult] = await this.db
      .select({ count: sql<number>`cast(count(*) as integer)` })
      .from(tasks)
      .where(and(eq(tasks.projectId, project.id), isNull(tasks.deletedAt)));
    const taskCount = taskCountResult?.count || 0;

    // Fetch latest project update
    let latestUpdate: ProjectUpdateResponseDto | null = null;
    const [latestUpdateData] = await this.db
      .select({
        id: projectUpdates.id,
        projectId: projectUpdates.projectId,
        updateTypeId: projectUpdates.updateTypeId,
        updateTypeName: projectUpdateTypes.name,
        updateTypeIcon: projectUpdateTypes.icon,
        updateTypeColor: projectUpdateTypes.color,
        authorId: projectUpdates.authorId,
        authorDisplayName: users.displayName,
        authorEmail: users.email,
        authorAvatarUrl: users.avatarUrl,
        authorRole: users.role,
        body: projectUpdates.body,
        createdAt: projectUpdates.createdAt,
        updatedAt: projectUpdates.updatedAt,
      })
      .from(projectUpdates)
      .innerJoin(projectUpdateTypes, eq(projectUpdates.updateTypeId, projectUpdateTypes.id))
      .innerJoin(users, eq(projectUpdates.authorId, users.id))
      .where(and(eq(projectUpdates.projectId, project.id), isNull(projectUpdates.deletedAt)))
      .orderBy(desc(projectUpdates.createdAt))
      .limit(1);

    if (latestUpdateData) {
      latestUpdate = {
        id: latestUpdateData.id,
        projectId: latestUpdateData.projectId,
        updateType: {
          id: latestUpdateData.updateTypeId,
          name: latestUpdateData.updateTypeName,
          icon: latestUpdateData.updateTypeIcon,
          color: latestUpdateData.updateTypeColor,
        },
        author: {
          id: latestUpdateData.authorId,
          displayName: latestUpdateData.authorDisplayName,
          email: latestUpdateData.authorEmail,
          avatarUrl: latestUpdateData.authorAvatarUrl,
          role: latestUpdateData.authorRole,
        },
        body: latestUpdateData.body,
        files: [], // Files are not needed in this lightweight response
        createdAt: latestUpdateData.createdAt,
        updatedAt: latestUpdateData.updatedAt,
      };
    }

    return {
      id: project.id,
      identifier: project.identifier,
      name: project.name,
      icon: project.icon,
      shortSummary: project.shortSummary,
      description: project.description,
      priority: project.priority,
      budget: project.budget,
      startDate: project.startDate,
      endDate: project.endDate,
      status,
      team,
      lead,
      assignees: assigneesList,
      createdBy: creator!,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      activeLabels,
      latestUpdate,
      taskCount,
      isDeleted: !!project.deletedAt,
      deletedAt: project.deletedAt,
    };
  }

  /**
   * Transform project emails to DTOs with the conversation summaries
   * Fetches latest message from each conversation for inbox-style list view
   */
  private async transformProjectEmailsToDtos(
    projectEmails: ProjectEmail[],
    userId: string,
  ): Promise<ProjectEmailResponseDto[]> {
    if (projectEmails.length === 0) {
      return [];
    }

    // Collect unique linkedBy user IDs and conversationIds
    const linkedByIds = [...new Set(projectEmails.map((pe) => pe.linkedBy))];
    const conversationIds = projectEmails.map((pe) => pe.conversationId);

    // Batch fetch users who linked the emails (include deleted)
    const linkedByUsersData = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(inArray(users.id, linkedByIds));

    // Batch fetch assignment counts for all linkedBy users
    const [projectCounts, taskCounts] = await Promise.all([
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
              linkedByIds.map((id) => sql`${id}::uuid`),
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
            .where(and(inArray(projects.leadId, linkedByIds), isNull(projects.deletedAt)))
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
              linkedByIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )}]`,
            isNull(tasks.deletedAt),
          ),
        )
        .groupBy(sql`unnest(${tasks.assignees})`)
        .then((results) => new Map(results.map((r) => [r.userId, r.count]))),
    ]);

    const linkedByMap = new Map(
      linkedByUsersData.map((u) => [
        u.id,
        {
          id: u.id,
          displayName: u.displayName,
          email: u.email,
          avatarUrl: u.avatarUrl,
          role: u.role,
          assignedProjectsCount: projectCounts.get(u.id) || 0,
          assignedTasksCount: taskCounts.get(u.id) || 0,
          isDeleted: !!u.deletedAt,
        } as ProjectEmailUserDto,
      ]),
    );

    // Batch fetch conversation summaries from Microsoft Graph
    // This fetches only the latest message from each conversation in parallel
    const conversationSummariesMap = await this.emailService.getConversationSummaries(userId, conversationIds);

    // Transform all project emails
    const results: ProjectEmailResponseDto[] = [];

    for (const projectEmail of projectEmails) {
      const linkedByUser = linkedByMap.get(projectEmail.linkedBy);
      const latestMessage = conversationSummariesMap.get(projectEmail.conversationId);

      // Skip if user not found or conversation summary not available
      if (!linkedByUser) {
        this.logger.warn(`LinkedBy user not found for project email ${projectEmail.id}`);
        continue;
      }

      if (!latestMessage) {
        this.logger.warn(`Conversation summary ${projectEmail.conversationId} not available, skipping`);
        continue;
      }

      // Transform latest message to lightweight conversation summary DTO
      const conversationDto: ProjectEmailConversationDto = {
        id: latestMessage.conversationId,
        subject: latestMessage.subject,
        preview: latestMessage.bodyPreview,
        from: {
          email: latestMessage.from.email,
          name: latestMessage.from.name,
        },
        hasAttachments: latestMessage.hasAttachments,
        isRead: latestMessage.isRead,
        receivedDateTime: latestMessage.receivedDateTime,
        sentDateTime: latestMessage.sentDateTime,
      };

      results.push({
        id: projectEmail.id,
        projectId: projectEmail.projectId,
        conversation: conversationDto,
        linkedBy: linkedByUser,
        linkedAt: projectEmail.linkedAt,
        createdAt: projectEmail.createdAt,
        updatedAt: projectEmail.updatedAt,
      });
    }

    return results;
  }
}
