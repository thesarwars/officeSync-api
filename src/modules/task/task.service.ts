import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ConflictException,
  forwardRef,
  Logger,
} from '@nestjs/common';
import { eq, and, isNull, isNotNull, or, inArray, desc, asc, sql, ilike } from 'drizzle-orm';
import { createHash } from 'crypto';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { tasks, taskEmails, taskSequences, Task, TaskEmail } from './schema/task.schema';
import { taskStatuses } from '../settings/schema/settings.schema';
import { ProjectService } from '../project/project.service';
import { EmailService } from '../email/email.service';
import { FileService } from '../file/file.service';
import { TaskLabelToggleService } from './services/task-label-toggle.service';
import { NotificationService } from '../notification/notification.service';
import { NotificationType } from '../notification/enums/notification-type.enum';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import {
  TaskPriority,
  CreateTaskDto,
  UpdateTaskDto,
  LinkMessageDto,
  TaskResponseDto,
  TaskEmailResponseDto,
  TaskEmailMessageDto,
  TaskEmailRecipientDto,
  TaskUserDto,
  TaskTeamDto,
  TaskStatusDto,
  TaskProjectDto,
  TaskActiveLabelDto,
  ParentTaskDto,
} from './dto/task.dto';
import { users } from '../user/schema/user.schema';
import { teams } from '../team/schema/team.schema';
import { projects } from '../project/schema/project.schema';
import { taskLabels } from '../settings/schema/settings.schema';
import { taskLabelToggles } from '../settings/schema/toggles.schema';
import { TimelineLoggerService } from '../project/timeline-logger.service';
import { LIST_SAFETY_CEILING } from '../../common/constants/list-limits';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';
import { EntitlementsService } from '../billing/entitlements.service';

/**
 * Advisory-lock namespace for task-sequence allocation, so these locks cannot
 * collide with an advisory lock taken anywhere else.
 */
const SEQUENCE_LOCK_NAMESPACE = 0x05f3;

/**
 * Stable 32-bit key identifying one sequence (a project's, or the global
 * TASK-{n} one). Hashed in JS rather than with Postgres' hashtext(), which is
 * undocumented.
 */
function sequenceLockKey(projectId: string | null): number {
  return createHash('sha1')
    .update(projectId ?? 'global-task-sequence')
    .digest()
    .readInt32BE(0);
}

interface QueryParams {
  parentOnly?: boolean;
  parentTaskId?: string;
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
   * guest (by GuestScopeGuard). `undefined` = no restriction; empty array = a
   * guest with no grants sees nothing (list fails safe rather than open).
   */
  allowedProjectIds?: string[];
}

/**
 * Task Service
 * Handles all task-related business logic with tenant isolation
 * Supports hierarchical tasks (sub-tasks) and unique task identifiers
 */
@Injectable()
export class TaskService {
  private readonly logger = new Logger(TaskService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly projectService: ProjectService,
    private readonly emailService: EmailService,
    private readonly fileService: FileService,
    private readonly labelToggleService: TaskLabelToggleService,
    @Inject(forwardRef(() => TimelineLoggerService))
    private readonly timelineLogger: TimelineLoggerService,
    private readonly notificationService: NotificationService,
    @Inject(forwardRef(() => AppWebSocketGateway)) private readonly wsGateway: AppWebSocketGateway,
    private readonly workspaceMemberService: WorkspaceMemberService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * Create a new task with smart defaults
   * - Auto-generates task identifier based on project or global sequence
   * - Sets default status if not provided
   * - Sets default priority to MEDIUM if not provided
   * - Links email message if messageId provided
   * Task identifier format:
   * - If linked to a project: {PROJECT_IDENTIFIER}-{SEQUENCE_NUMBER} (e.g., "ENG-123")
   * - If not linked to project: "TASK-{INCREMENTAL_NUMBER}" (e.g., "TASK-456")
   */
  async create(
    tenantId: string,
    userId: string,
    createDto: CreateTaskDto,
    tx?: DbTransaction,
  ): Promise<TaskResponseDto> {
    this.logger.log(`Creating task for tenant: ${tenantId}`);

    // Plan limit (EPIC-03): block a new task when the workspace is at its cap.
    await this.entitlements.assertCanCreate(tenantId, 'task');

    // Validate assignees are not archived
    await this.validateAssigneesNotArchived(tenantId, createDto.assignees);

    // Resolve the project up front — a read, and it must not hold the sequence
    // lock open while it runs.
    const project = createDto.projectId
      ? await this.projectService.findOne(tenantId, createDto.projectId)
      : null;

    // If parent task is specified, verify it exists
    if (createDto.parentTaskId) {
      await this.findOne(tenantId, createDto.parentTaskId);
    }

    // Get default status if not provided
    let statusId = createDto.statusId || undefined;
    if (!statusId) {
      const defaultStatusId = await this.getDefaultTaskStatusId(tenantId);
      statusId = defaultStatusId || undefined;
    }

    // Set default priority if not provided
    const priority = createDto.priority || TaskPriority.MEDIUM;

    /**
     * Allocate the identifier and insert the task together, so a failed insert
     * cannot leave the sequence advanced past a task that does not exist.
     * Everything after this — files, labels, timeline, notifications — stays
     * outside: those are follow-on effects whose failure has never rolled the
     * task back, and some of them leave the database entirely.
     */
    const allocateAndInsert = async (t: DbTransaction) => {
      const taskNumber = await this.getNextTaskNumber(createDto.projectId ?? null, t);
      const identifier = project ? `${project.identifier}-${taskNumber}` : `TASK-${taskNumber}`;

      const [created] = await t
        .insert(tasks)
        .values({
          tenantId,
          taskIdentifier: identifier,
          projectId: createDto.projectId,
          name: createDto.name,
          statusId,
          teamId: createDto.teamId,
          assignees: createDto.assignees || [],
          priority,
          startDate: createDto.startDate,
          endDate: createDto.endDate,
          budget: createDto.budget,
          shortSummary: createDto.shortSummary,
          description: createDto.description,
          parentTaskId: createDto.parentTaskId,
          createdBy: userId,
        })
        .returning();

      return created;
    };

    const task = tx ? await allocateAndInsert(tx) : await this.db.transaction(allocateAndInsert);

    if (!task) {
      throw new BadRequestException('Failed to create task');
    }

    const taskIdentifier = task.taskIdentifier;

    // Link email message if provided
    if (createDto.messageId) {
      await this.linkMessage(tenantId, task.id, userId, {
        messageId: createDto.messageId,
        subjectSnapshot: createDto.subjectSnapshot,
      });
    }

    // Link files if provided
    if (createDto.fileIds && createDto.fileIds.length > 0) {
      await Promise.all(
        createDto.fileIds.map((fileId) => this.fileService.linkFile(fileId, tenantId, 'task', task.id)),
      );
    }

    // Activate labels if provided
    if (createDto.labelIds && createDto.labelIds.length > 0) {
      await this.labelToggleService.activateLabels(tenantId, task.id, createDto.labelIds, userId);
      this.logger.log(`Activated ${createDto.labelIds.length} label(s) for task: ${task.id}`);
    }

    // Log to project timeline if task is linked to a project (exclude sub-tasks)
    if (createDto.projectId && !createDto.parentTaskId) {
      await this.timelineLogger.logEvent({
        tenantId,
        projectId: createDto.projectId,
        eventType: 'project.task.created',
        entityType: 'task',
        entityId: task.id,
        actorId: userId,
        eventTimestamp: task.createdAt,
      });
    }

    // Get actor user object for notifications
    const actor = await this.notificationService.getUserForNotification(userId);

    // Send notifications to assignees
    if (task.assignees && task.assignees.length > 0) {
      const assigneesToNotify = task.assignees.filter((assigneeId) => assigneeId !== userId);
      if (assigneesToNotify.length > 0) {
        await this.notificationService.createBatch(tenantId, assigneesToNotify, NotificationType.TASK_ASSIGNED, {
          taskId: task.id,
          taskName: task.name,
          taskIdentifier,
          projectId: task.projectId,
          actor,
          message: `${actor.displayName} assigned you to a new task "${task.name}"`,
          timestamp: new Date().toISOString(),
        });
        this.logger.log(`Sent task assignment notifications to ${assigneesToNotify.length} user(s)`);
      }
    }

    this.logger.log(`Task created successfully: ${task.id} with identifier: ${taskIdentifier}`);
    return this.transformToResponseDto(task);
  }

  /**
   * Get next task number from task_sequences
   * @param projectId - Project ID for project-specific sequence, null for global TASK-{n} sequence
   */
  private async getNextTaskNumber(projectId: string | null, tx?: DbTransaction): Promise<number> {
    const allocate = async (t: DbExecutor): Promise<number> => {
      // Serialize allocation for this sequence before touching it. FOR UPDATE
      // alone is not enough: the first task for a project has no row to lock,
      // so concurrent callers would each insert a sequence and each return 1.
      // task_sequences.project_id carries no unique constraint to fall back on,
      // and an advisory lock needs no schema change. It is released when the
      // transaction ends, however it ends.
      await t.execute(
        sql`SELECT pg_advisory_xact_lock(${SEQUENCE_LOCK_NAMESPACE}, ${sequenceLockKey(projectId)})`,
      );

      const [sequence] = await t
        .select()
        .from(taskSequences)
        .where(
          projectId
            ? and(eq(taskSequences.projectId, projectId), isNull(taskSequences.deletedAt))
            : and(isNull(taskSequences.projectId), isNull(taskSequences.deletedAt)),
        )
        .for('update')
        .limit(1);

      if (sequence) {
        // Increment existing sequence
        const nextNumber = sequence.nextTaskNumber;

        await t
          .update(taskSequences)
          .set({
            nextTaskNumber: nextNumber + 1,
            updatedAt: new Date(),
          })
          .where(eq(taskSequences.id, sequence.id));

        return nextNumber;
      }

      // Create new sequence
      await t.insert(taskSequences).values({
        projectId,
        nextTaskNumber: 2, // Next one will be 2
      });

      return 1; // First task number
    };

    // Reuse the caller's transaction when composing; otherwise open our own so
    // the lock and the increment commit together.
    return tx ? allocate(tx) : this.db.transaction(allocate);
  }

  /**
   * Get default task status ID for tenant
   * Returns first task status (by order) or null if none exist
   */
  private async getDefaultTaskStatusId(tenantId: string): Promise<string | null> {
    const [defaultStatus] = await this.db
      .select()
      .from(taskStatuses)
      .where(and(eq(taskStatuses.tenantId, tenantId), isNull(taskStatuses.deletedAt)))
      .orderBy(taskStatuses.order)
      .limit(1);

    return defaultStatus?.id || null;
  }

  /**
   * Find all tasks for a tenant (non-deleted)
   * Can be filtered by projectId
   * Optionally paginated - if pagination params provided, returns paginated response
   */
  async findAll(tenantId: string, projectId?: string, queryParams?: QueryParams): Promise<TaskResponseDto[]> {
    this.logger.log(`Finding all tasks for tenant: ${tenantId}`);

    // Guest scoping: an empty allow-set means "see nothing" — short-circuit so the
    // task list can never fail open when a guest holds no grants.
    if (queryParams?.allowedProjectIds !== undefined && queryParams.allowedProjectIds.length === 0) {
      return [];
    }

    const conditions = [eq(tasks.tenantId, tenantId)];

    if (queryParams?.allowedProjectIds !== undefined) {
      conditions.push(inArray(tasks.projectId, queryParams.allowedProjectIds));
    }

    // Apply archive filters
    if (queryParams?.deletedOnly) {
      conditions.push(isNotNull(tasks.deletedAt));
    } else if (queryParams?.includeDeleted) {
      // No deletedAt filter — return both active and deleted
    } else {
      conditions.push(isNull(tasks.deletedAt));
    }

    if (projectId) {
      conditions.push(eq(tasks.projectId, projectId));
    }

    // Filter by parent-child relationship
    if (queryParams?.parentTaskId) {
      // Fetch sub-tasks of a specific parent task (takes precedence over parentOnly)
      conditions.push(eq(tasks.parentTaskId, queryParams.parentTaskId));
    } else if (queryParams?.parentOnly) {
      // Fetch only parent tasks (exclude sub-tasks)
      conditions.push(isNull(tasks.parentTaskId));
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
      conditions.push(eq(tasks.priority, queryParams.priority as TaskPriority));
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
      //   .from(tasks)
      //   .where(whereConditions);

      // const total = Number(count);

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

      // Get paginated data
      const allTasks = await this.db
        .select()
        .from(tasks)
        .where(whereConditions)
        .orderBy(orderByClause)
        .limit(limit)
        .offset(offset);

      return await Promise.all(allTasks.map((task) => this.transformToResponseDto(task)));
    }

    // Otherwise, return all tasks (no pagination), up to the safety ceiling
    const allTasks = await this.db.select().from(tasks).where(whereConditions).limit(LIST_SAFETY_CEILING);

    if (allTasks.length === LIST_SAFETY_CEILING) {
      this.logger.warn(
        `Task list hit the ${LIST_SAFETY_CEILING}-row safety ceiling for tenant ${tenantId}; ` +
          `the response is truncated. Raise LIST_SAFETY_CEILING or paginate this caller.`,
      );
    }

    // Transform to response DTOs with related objects
    return Promise.all(allTasks.map((task) => this.transformToResponseDto(task)));
  }

  /**
   * Find a single task by ID
   */
  async findOne(tenantId: string, taskId: string): Promise<TaskResponseDto> {
    this.logger.log(`Finding task: ${taskId} for tenant: ${tenantId}`);

    const [task] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!task) {
      throw new NotFoundException(`Task not found`);
    }

    return this.transformToResponseDto(task);
  }

  /**
   * Validate that a task is either the parent itself or a direct sub-task of the parent.
   * Returns the validated task's raw record for further use.
   */
  async validateTaskBelongsToParent(tenantId: string, parentTaskId: string, taskId: string): Promise<Task> {
    // If same ID, just verify the task exists
    const [task] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    // If taskId !== parentTaskId, it must be a direct sub-task
    if (taskId !== parentTaskId && task.parentTaskId !== parentTaskId) {
      throw new BadRequestException('Task does not belong to the specified parent task');
    }

    return task;
  }

  /**
   * Get all sub-tasks of a parent task
   */
  async findSubTasks(tenantId: string, parentTaskId: string): Promise<TaskResponseDto[]> {
    this.logger.log(`Finding sub-tasks for parent task: ${parentTaskId}`);

    // Verify parent task exists
    await this.findOne(tenantId, parentTaskId);

    const subTasks = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.parentTaskId, parentTaskId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)));

    // Transform to response DTOs with related objects
    return Promise.all(subTasks.map((task) => this.transformToResponseDto(task)));
  }

  /**
   * Update a task
   */
  async update(tenantId: string, taskId: string, updateDto: UpdateTaskDto, userId: string): Promise<TaskResponseDto> {
    this.logger.log(`Updating task: ${taskId} for tenant: ${tenantId}`);

    // Verify task exists and get current state for comparison
    const existingTask = await this.findOne(tenantId, taskId);

    // If parent task is being changed, verify new parent exists
    if (updateDto.parentTaskId) {
      await this.findOne(tenantId, updateDto.parentTaskId);

      // Prevent circular parent-child relationships
      if (updateDto.parentTaskId === taskId) {
        throw new BadRequestException('A task cannot be its own parent');
      }
    }

    // Validate new assignees are not archived
    await this.validateAssigneesNotArchived(tenantId, updateDto.assignees);

    // Extract fileIds and labelIds before updating task
    const { fileIds, labelIds, ...taskUpdateData } = updateDto;

    const [updatedTask] = await this.db
      .update(tasks)
      .set({
        ...taskUpdateData,
        updatedBy: userId,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, taskId))
      .returning();

    if (!updatedTask) {
      throw new BadRequestException('Failed to update task');
    }

    // Link files if provided
    if (fileIds && fileIds.length > 0) {
      await Promise.all(fileIds.map((fileId) => this.fileService.linkFile(fileId, tenantId, 'task', taskId)));
    }

    // Sync labels if provided
    if (labelIds !== undefined) {
      await this.syncLabels(tenantId, taskId, labelIds, userId);
    }

    // Get actor user object for notifications
    const actor = await this.notificationService.getUserForNotification(userId);

    // Send notifications for new assignees and emit WebSocket events
    if (updateDto.assignees) {
      const existingAssigneeIds = existingTask.assignees?.map((a) => a.id) || [];
      const newAssigneeIds = updateDto.assignees.filter(
        (assigneeId) => !existingAssigneeIds.includes(assigneeId) && assigneeId !== userId,
      );
      const removedAssigneeIds = existingAssigneeIds.filter((assigneeId) => !updateDto.assignees!.includes(assigneeId));

      if (newAssigneeIds.length > 0) {
        await this.notificationService.createBatch(tenantId, newAssigneeIds, NotificationType.TASK_ASSIGNED, {
          taskId: updatedTask.id,
          taskName: updatedTask.name,
          taskIdentifier: updatedTask.taskIdentifier,
          projectId: updatedTask.projectId,
          actor,
          message: `${actor.displayName} assigned you to task "${updatedTask.name}"`,
        });
        this.logger.log(`Sent task assignment notifications to ${newAssigneeIds.length} new assignee(s)`);

        // Emit WebSocket events for each new assignee
        for (const newAssigneeId of newAssigneeIds) {
          this.wsGateway.emitToTask(taskId, 'task:assigned', {
            taskId: updatedTask.id,
            projectId: updatedTask.projectId,
            userId: newAssigneeId,
            actor,
            timestamp: new Date().toISOString(),
          });

          // Also emit to project room if task belongs to a project
          if (updatedTask.projectId) {
            this.wsGateway.emitToProject(updatedTask.projectId, 'task:assigned', {
              taskId: updatedTask.id,
              projectId: updatedTask.projectId,
              userId: newAssigneeId,
              actor,
              timestamp: new Date().toISOString(),
            });
          }
        }
      }

      // Send notifications and emit WebSocket events for removed assignees
      if (removedAssigneeIds.length > 0) {
        const removedIdsExcludingActor = removedAssigneeIds.filter((id) => id !== userId);

        if (removedIdsExcludingActor.length > 0) {
          await this.notificationService.createBatch(
            tenantId,
            removedIdsExcludingActor,
            NotificationType.TASK_UNASSIGNED,
            {
              taskId: updatedTask.id,
              taskName: updatedTask.name,
              taskIdentifier: updatedTask.taskIdentifier,
              projectId: updatedTask.projectId,
              actor,
              message: `${actor.displayName} removed you from task "${updatedTask.name}"`,
            },
          );
          this.logger.log(
            `Sent task unassignment notifications to ${removedIdsExcludingActor.length} removed assignee(s)`,
          );
        }

        for (const removedAssigneeId of removedAssigneeIds) {
          this.wsGateway.emitToTask(taskId, 'task:unassigned', {
            taskId: updatedTask.id,
            projectId: updatedTask.projectId,
            userId: removedAssigneeId,
            actor,
            timestamp: new Date().toISOString(),
          });

          // Also emit to project room
          if (updatedTask.projectId) {
            this.wsGateway.emitToProject(updatedTask.projectId, 'task:unassigned', {
              taskId: updatedTask.id,
              projectId: updatedTask.projectId,
              userId: removedAssigneeId,
              actor,
              timestamp: new Date().toISOString(),
            });
          }
        }
        this.logger.log(`Removed ${removedAssigneeIds.length} assignee(s) from task`);
      }
    }

    // Track ALL field changes with old/new values
    const changes: string[] = [];
    const changeDetails: Record<string, { from: any; to: any }> = {};

    // Track name change
    if (updateDto.name && updateDto.name !== existingTask.name) {
      changes.push('name');
      changeDetails.name = { from: existingTask.name, to: updateDto.name };
    }

    // Track status change
    if (updateDto.statusId && updateDto.statusId !== existingTask.status?.id) {
      changes.push('status');
      // Fetch new status name
      const [newStatus] = await this.db
        .select({ name: taskStatuses.name })
        .from(taskStatuses)
        .where(eq(taskStatuses.id, updateDto.statusId))
        .limit(1);
      changeDetails.status = {
        from: existingTask.status?.name || null,
        to: newStatus?.name || updateDto.statusId,
      };
    }

    // Track priority change
    if (updateDto.priority && updateDto.priority !== existingTask.priority) {
      changes.push('priority');
      changeDetails.priority = { from: existingTask.priority, to: updateDto.priority };
    }

    // Track budget change
    if (updateDto.budget !== undefined && updateDto.budget !== existingTask.budget) {
      changes.push('budget');
      changeDetails.budget = { from: existingTask.budget, to: updateDto.budget };
    }

    // Track shortSummary change
    if (updateDto.shortSummary !== undefined && updateDto.shortSummary !== existingTask.shortSummary) {
      changes.push('shortSummary');
      changeDetails.shortSummary = { from: existingTask.shortSummary, to: updateDto.shortSummary };
    }

    // Track description change
    if (updateDto.description !== undefined && updateDto.description !== existingTask.description) {
      changes.push('description');
      changeDetails.description = { from: existingTask.description, to: updateDto.description };
    }

    // Track startDate change
    if (updateDto.startDate !== undefined && updateDto.startDate !== existingTask.startDate) {
      changes.push('startDate');
      changeDetails.startDate = { from: existingTask.startDate, to: updateDto.startDate };
    }

    // Track endDate change
    if (updateDto.endDate !== undefined && updateDto.endDate !== existingTask.endDate) {
      changes.push('endDate');
      changeDetails.endDate = { from: existingTask.endDate, to: updateDto.endDate };
    }

    // Track projectId change
    if (updateDto.projectId !== undefined && updateDto.projectId !== existingTask.project?.id) {
      changes.push('project');
      // Fetch new project name if projectId is provided (not null)
      let newProjectName: string | null = null;
      if (updateDto.projectId) {
        const [newProject] = await this.db
          .select({ name: projects.name })
          .from(projects)
          .where(eq(projects.id, updateDto.projectId))
          .limit(1);
        newProjectName = newProject?.name || updateDto.projectId;
      }
      changeDetails.project = {
        from: existingTask.project?.name || null,
        to: newProjectName,
      };
    }

    // Track parentTaskId change
    if (updateDto.parentTaskId !== undefined) {
      const existingParentId = existingTask.parentTask?.id || null;
      const newParentId = updateDto.parentTaskId || null;

      if (existingParentId !== newParentId) {
        changes.push('parentTask');
        // Fetch new parent task name if parentTaskId is provided (not null)
        let newParentTaskName: string | null = null;
        if (updateDto.parentTaskId) {
          const [newParentTask] = await this.db
            .select({ name: tasks.name })
            .from(tasks)
            .where(eq(tasks.id, updateDto.parentTaskId))
            .limit(1);
          newParentTaskName = newParentTask?.name || updateDto.parentTaskId;
        }
        changeDetails.parentTask = {
          from: existingTask.parentTask?.name || null,
          to: newParentTaskName,
        };
      }
    }

    // Track teamId change
    if (updateDto.teamId !== undefined && updateDto.teamId !== existingTask.team?.id) {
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
        from: existingTask.team?.name || null,
        to: newTeamName,
      };
    }

    // Note: Assignee changes are NOT tracked here — dedicated events
    // (task:assigned / task:unassigned) are already emitted above.
    // Including assignees in the general task:updated event would cause duplicate WS events.

    // Track label changes
    if (labelIds !== undefined) {
      const existingLabelIds = existingTask.activeLabels?.map((l) => l.id) || [];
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
      const message = this.generateTaskUpdateMessage(actor.displayName, updatedTask.name, changes, changeDetails);

      const allAssigneeIds = (existingTask.assignees?.map((a) => a.id) || []).filter(
        (id): id is string => !!id && id !== userId,
      );

      if (allAssigneeIds.length > 0) {
        await this.notificationService.createBatch(tenantId, allAssigneeIds, NotificationType.TASK_UPDATED, {
          taskId: updatedTask.id,
          taskName: updatedTask.name,
          taskIdentifier: updatedTask.taskIdentifier,
          projectId: updatedTask.projectId,
          changes,
          changeDetails,
          actor,
          message,
          timestamp: new Date().toISOString(),
        });
        this.logger.log(`Sent task update notifications to ${allAssigneeIds.length} assignee(s)`);
      }

      // Emit WebSocket event for task updates with full change tracking
      this.wsGateway.emitToTask(taskId, 'task:updated', {
        taskId: updatedTask.id,
        projectId: updatedTask.projectId,
        changes,
        changeDetails,
        actor,
        timestamp: new Date().toISOString(),
      });

      // Also emit to project room if task belongs to a project
      if (updatedTask.projectId) {
        this.wsGateway.emitToProject(updatedTask.projectId, 'task:updated', {
          taskId: updatedTask.id,
          projectId: updatedTask.projectId,
          changes,
          changeDetails,
          actor,
          timestamp: new Date().toISOString(),
        });
      }

      this.logger.log(`Task updated with changes: ${changes.join(', ')}`);
    }

    this.logger.log(`Task updated successfully: ${taskId}`);
    return this.transformToResponseDto(updatedTask);
  }

  /**
   * Soft delete a task
   * Optionally cascade-deletes sub-tasks when deleteSubTasks is true
   */
  async remove(tenantId: string, taskId: string, userId: string, deleteSubTasks?: boolean): Promise<void> {
    this.logger.log(`Soft deleting task: ${taskId} for tenant: ${tenantId}`);

    // Verify task exists and get its details
    const task = await this.findOne(tenantId, taskId);

    // Check if task has sub-tasks
    const subTasks = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.parentTaskId, taskId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)));

    if (subTasks.length > 0) {
      if (deleteSubTasks) {
        // Cascade delete sub-tasks
        for (const subTask of subTasks) {
          await this.db
            .update(tasks)
            .set({ updatedBy: userId, deletedAt: new Date(), updatedAt: new Date() })
            .where(eq(tasks.id, subTask.id));
        }
        this.logger.log(`Cascade archived ${subTasks.length} sub-task(s) for task: ${taskId}`);
      } else {
        throw new BadRequestException(
          'Cannot archive task with sub-tasks. Archive sub-tasks first or use deleteSubTasks=true.',
        );
      }
    }

    await this.db
      .update(tasks)
      .set({
        updatedBy: userId,
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, taskId));

    // Also soft delete the corresponding timeline entry if task was linked to a project
    if (task.project?.id) {
      await this.timelineLogger.deleteEvent('task', taskId);
    }

    this.logger.log(`Task soft deleted successfully: ${taskId}`);
  }

  /**
   * Restore a soft-deleted task
   * Validates parent task and project are active before restoring
   */
  async restore(tenantId: string, taskId: string): Promise<TaskResponseDto> {
    this.logger.log(`Restoring task: ${taskId} for tenant: ${tenantId}`);

    const [task] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId)))
      .limit(1);

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (!task.deletedAt) {
      throw new ConflictException('Task is already active');
    }

    // Restoring reactivates a row the usage count didn't see, so it must respect
    // the plan cap too — else archive+restore bypasses it (EPIC-03).
    await this.entitlements.assertCanCreate(tenantId, 'task');

    // Validate parent task is active (if task has a parent)
    if (task.parentTaskId) {
      const [parentTask] = await this.db
        .select({ id: tasks.id, deletedAt: tasks.deletedAt })
        .from(tasks)
        .where(eq(tasks.id, task.parentTaskId))
        .limit(1);

      if (parentTask?.deletedAt) {
        throw new BadRequestException('Parent task is archived. Restore the parent task first.');
      }
    }

    // Validate project is active (if task belongs to a project)
    if (task.projectId) {
      const [project] = await this.db
        .select({ id: projects.id, deletedAt: projects.deletedAt })
        .from(projects)
        .where(eq(projects.id, task.projectId))
        .limit(1);

      if (project?.deletedAt) {
        throw new BadRequestException('Associated project is archived. Restore the project first.');
      }
    }

    const [restoredTask] = await this.db
      .update(tasks)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(tasks.id, taskId))
      .returning();

    this.logger.log(`Task restored successfully: ${taskId}`);
    return this.transformToResponseDto(restoredTask);
  }

  /**
   * Validate that assignees are not archived users
   * Called during create and update to block new assignments to archived members
   */
  async validateAssigneesNotArchived(tenantId: string, assignees?: string[]): Promise<void> {
    if (!assignees || assignees.length === 0) return;

    // "Archived" is a per-workspace membership state, not a deleted account:
    // checking users.deleted_at here would never fire again.
    const uniqueIds = [...new Set(assignees)];
    const notMembers = await this.workspaceMemberService.findNonActiveMembers(tenantId, uniqueIds);

    if (notMembers.length > 0) {
      throw new BadRequestException('Cannot assign an archived member to a task');
    }
  }

  /**
   * Link an email message to a task
   */
  async linkMessage(
    tenantId: string,
    taskId: string,
    userId: string,
    linkDto: LinkMessageDto,
  ): Promise<TaskEmailResponseDto> {
    const decodedMsgId = decodeURIComponent(linkDto.messageId);

    this.logger.log(`Linking message ${decodedMsgId} to task: ${taskId}`);

    // Verify task exists and belongs to tenant
    await this.findOne(tenantId, taskId);

    // Check if message is already linked
    const existing = await this.db
      .select()
      .from(taskEmails)
      .where(and(eq(taskEmails.taskId, taskId), eq(taskEmails.messageId, decodedMsgId), isNull(taskEmails.deletedAt)))
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException('Email message is already linked to this task');
    }

    const [linkedMessage] = await this.db
      .insert(taskEmails)
      .values({
        taskId,
        messageId: decodedMsgId,
        subjectSnapshot: linkDto.subjectSnapshot,
        linkedBy: userId,
      })
      .returning();

    if (!linkedMessage) {
      throw new BadRequestException('Failed to link message');
    }

    // Store internetMessageId for cross-user lookup (non-critical)
    try {
      const internetMsgId = await this.emailService.fetchInternetMessageId(userId, decodedMsgId);
      if (internetMsgId) {
        await this.db
          .update(taskEmails)
          .set({ internetMessageId: internetMsgId })
          .where(eq(taskEmails.id, linkedMessage.id));
        linkedMessage.internetMessageId = internetMsgId;
      }
    } catch (error) {
      this.logger.warn(`Failed to store internetMessageId for task email ${linkedMessage.id}`, error);
    }

    this.logger.log(`Message linked successfully to task: ${taskId}`);

    // Transform to DTO with message data
    const [transformedMessage] = await this.transformTaskEmailsToDtos([linkedMessage], userId);

    if (!transformedMessage) {
      throw new NotFoundException('Failed to fetch message data for linked email');
    }

    return transformedMessage;
  }

  /**
   * Get all linked messages for a task with full message data
   */
  async getLinkedMessages(tenantId: string, taskId: string, userId: string): Promise<TaskEmailResponseDto[]> {
    this.logger.log(`Getting linked messages for task: ${taskId}`);

    // Verify task exists and belongs to tenant
    await this.findOne(tenantId, taskId);

    const linkedMessages = await this.db
      .select()
      .from(taskEmails)
      .where(and(eq(taskEmails.taskId, taskId), isNull(taskEmails.deletedAt)));

    if (linkedMessages.length === 0) {
      return [];
    }

    // Transform to DTOs with message data
    return this.transformTaskEmailsToDtos(linkedMessages, userId);
  }

  /**
   * Unlink an email message from a task
   */
  async unlinkMessage(tenantId: string, taskId: string, messageId: string): Promise<void> {
    this.logger.log(`Unlinking message ${messageId} from task: ${taskId}`);

    // Verify task exists and belongs to tenant
    await this.findOne(tenantId, taskId);

    const [messageLink] = await this.db
      .select()
      .from(taskEmails)
      .where(and(eq(taskEmails.taskId, taskId), eq(taskEmails.messageId, messageId), isNull(taskEmails.deletedAt)))
      .limit(1);

    if (!messageLink) {
      throw new NotFoundException('Message link not found');
    }

    await this.db
      .update(taskEmails)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(taskEmails.id, messageLink.id));

    this.logger.log(`Message unlinked successfully from task: ${taskId}`);
  }

  /**
   * Generate contextual message for task update notification
   * Example: "John Doe updated task 'Fix Login Bug' - changed status to Completed, priority to high, and budget to $5,000"
   */
  private generateTaskUpdateMessage(
    actorName: string,
    taskName: string,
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
        case 'project':
          changeParts.push(`project to ${detail.to}`);
          break;
        case 'parentTask':
          changeParts.push(`parent task to ${detail.to}`);
          break;
        case 'team':
          changeParts.push(`team to ${detail.to}`);
          break;
        case 'assignees':
          const addedCount = (detail.to as string[]).filter((id) => !(detail.from as string[]).includes(id)).length;
          const removedCount = (detail.from as string[]).filter((id) => !(detail.to as string[]).includes(id)).length;
          if (addedCount > 0 && removedCount > 0) {
            changeParts.push(`assignees (${addedCount} added, ${removedCount} removed)`);
          } else if (addedCount > 0) {
            changeParts.push(`${addedCount} assignee${addedCount > 1 ? 's' : ''}`);
          } else if (removedCount > 0) {
            changeParts.push(`removed ${removedCount} assignee${removedCount > 1 ? 's' : ''}`);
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
      return `${actorName} updated task "${taskName}"`;
    }

    if (changeParts.length === 1) {
      return `${actorName} updated task "${taskName}" - changed ${changeParts[0]}`;
    }

    if (changeParts.length === 2) {
      return `${actorName} updated task "${taskName}" - changed ${changeParts[0]} and ${changeParts[1]}`;
    }

    const lastChange = changeParts.pop();
    return `${actorName} updated task "${taskName}" - changed ${changeParts.join(', ')}, and ${lastChange}`;
  }

  /**
   * Sync labels for a task (used during task update)
   * Deactivates labels not in the new list and activates new labels
   */
  private async syncLabels(tenantId: string, taskId: string, labelIds: string[], userId: string): Promise<void> {
    this.logger.log(`Syncing labels for task: ${taskId}`);

    // Get currently active labels
    const activeLabels = await this.db
      .select({ labelId: taskLabelToggles.labelId })
      .from(taskLabelToggles)
      .where(
        and(
          eq(taskLabelToggles.taskId, taskId),
          eq(taskLabelToggles.isActive, true),
          isNull(taskLabelToggles.deletedAt),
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
        .update(taskLabelToggles)
        .set({
          isActive: false,
          activeTo: new Date(),
          deactivatedBy: userId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(taskLabelToggles.taskId, taskId),
            inArray(taskLabelToggles.labelId, labelsToDeactivate),
            eq(taskLabelToggles.isActive, true),
            isNull(taskLabelToggles.deletedAt),
          ),
        );
      this.logger.log(`Deactivated ${labelsToDeactivate.length} label(s) for task: ${taskId}`);
    }

    // Activate new labels
    if (labelsToActivate.length > 0) {
      await this.labelToggleService.activateLabels(tenantId, taskId, labelsToActivate, userId);
      this.logger.log(`Activated ${labelsToActivate.length} label(s) for task: ${taskId}`);
    }
  }

  /**
   * Transform raw task data to response DTO with related objects
   * Fetches project, status, team, assignees, creator, and parent task identifier in optimized queries
   */
  private async transformToResponseDto(task: Task): Promise<TaskResponseDto> {
    // Fetch project if projectId exists (include deleted — show with isDeleted flag)
    let project: TaskProjectDto | null = null;
    if (task.projectId) {
      const [projectData] = await this.db
        .select({
          id: projects.id,
          name: projects.name,
          identifier: projects.identifier,
          icon: projects.icon,
          deletedAt: projects.deletedAt,
        })
        .from(projects)
        .where(eq(projects.id, task.projectId))
        .limit(1);
      if (projectData) {
        project = {
          id: projectData.id,
          name: projectData.name,
          identifier: projectData.identifier,
          icon: projectData.icon,
          isDeleted: !!projectData.deletedAt,
        };
      }
    }

    // Fetch parent task object if parentTaskId exists (include deleted)
    let parentTask: ParentTaskDto | null = null;
    if (task.parentTaskId) {
      const [parentTaskData] = await this.db
        .select({
          id: tasks.id,
          taskIdentifier: tasks.taskIdentifier,
          name: tasks.name,
          priority: tasks.priority,
          statusId: tasks.statusId,
          deletedAt: tasks.deletedAt,
        })
        .from(tasks)
        .where(eq(tasks.id, task.parentTaskId))
        .limit(1);

      if (parentTaskData) {
        // Fetch parent task status
        let parentStatus: TaskStatusDto | null = null;
        if (parentTaskData.statusId) {
          const [parentStatusData] = await this.db
            .select({
              id: taskStatuses.id,
              name: taskStatuses.name,
              color: taskStatuses.color,
              order: taskStatuses.order,
            })
            .from(taskStatuses)
            .where(and(eq(taskStatuses.id, parentTaskData.statusId), isNull(taskStatuses.deletedAt)))
            .limit(1);
          parentStatus = parentStatusData || null;
        }

        // Count sub-tasks of the parent
        const [parentSubTaskCount] = await this.db
          .select({ count: sql<number>`cast(count(*) as integer)` })
          .from(tasks)
          .where(and(eq(tasks.parentTaskId, parentTaskData.id), isNull(tasks.deletedAt)));

        parentTask = {
          id: parentTaskData.id,
          taskIdentifier: parentTaskData.taskIdentifier,
          name: parentTaskData.name,
          priority: parentTaskData.priority,
          status: parentStatus,
          subTaskCount: parentSubTaskCount?.count || 0,
          isDeleted: !!parentTaskData.deletedAt,
        };
      }
    }

    // Fetch status if statusId exists
    let status: TaskStatusDto | null = null;
    if (task.statusId) {
      const [statusData] = await this.db
        .select({
          id: taskStatuses.id,
          name: taskStatuses.name,
          color: taskStatuses.color,
          order: taskStatuses.order,
        })
        .from(taskStatuses)
        .where(and(eq(taskStatuses.id, task.statusId), isNull(taskStatuses.deletedAt)))
        .limit(1);
      status = statusData || null;
    }

    // Fetch team if teamId exists (include deleted — show with isDeleted flag)
    let team: TaskTeamDto | null = null;
    if (task.teamId) {
      const [teamData] = await this.db
        .select({
          id: teams.id,
          name: teams.name,
          identifier: teams.identifier,
          icon: teams.icon,
          deletedAt: teams.deletedAt,
        })
        .from(teams)
        .where(eq(teams.id, task.teamId))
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

    // Collect all user IDs (assignees + creator) to fetch counts in batch
    const allUserIds: string[] = [task.createdBy];
    if (task.assignees && task.assignees.length > 0) allUserIds.push(...task.assignees);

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

    // Fetch assignees (include deleted — show with isDeleted flag)
    let assigneesList: TaskUserDto[] = [];
    if (task.assignees && task.assignees.length > 0) {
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
        .where(inArray(users.id, task.assignees));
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
      .where(eq(users.id, task.createdBy))
      .limit(1);

    const creator: TaskUserDto | null = creatorData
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
        id: taskLabels.id,
        name: taskLabels.name,
        icon: taskLabels.icon,
        color: taskLabels.color,
        activeFrom: taskLabelToggles.activeFrom,
      })
      .from(taskLabelToggles)
      .innerJoin(taskLabels, eq(taskLabelToggles.labelId, taskLabels.id))
      .where(
        and(
          eq(taskLabelToggles.taskId, task.id),
          eq(taskLabelToggles.isActive, true),
          isNull(taskLabelToggles.deletedAt),
          isNull(taskLabels.deletedAt),
        ),
      );
    const activeLabels: TaskActiveLabelDto[] = activeLabelData;

    // Fetch sub-task count (tasks where parentTaskId equals this task's id)
    const [subTaskCountResult] = await this.db
      .select({ count: sql<number>`cast(count(*) as integer)` })
      .from(tasks)
      .where(and(eq(tasks.parentTaskId, task.id), isNull(tasks.deletedAt)));
    const subTaskCount = subTaskCountResult?.count || 0;

    return {
      id: task.id,
      taskIdentifier: task.taskIdentifier,
      name: task.name,
      shortSummary: task.shortSummary,
      description: task.description,
      priority: task.priority,
      budget: task.budget,
      startDate: task.startDate,
      endDate: task.endDate,
      project,
      parentTask,
      status,
      team,
      assignees: assigneesList,
      createdBy: creator!,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      activeLabels,
      subTaskCount,
      isDeleted: !!task.deletedAt,
      deletedAt: task.deletedAt,
    };
  }

  /**
   * Transform task emails to DTOs with message data (batch optimized)
   * Fetches messages from Microsoft Graph and user data
   */
  private async transformTaskEmailsToDtos(
    taskEmailsList: TaskEmail[],
    userId: string,
  ): Promise<TaskEmailResponseDto[]> {
    if (taskEmailsList.length === 0) {
      return [];
    }

    // Collect unique linkedBy user IDs and messageIds
    const linkedByIds = [...new Set(taskEmailsList.map((te) => te.linkedBy))];
    const messageIds = taskEmailsList.map((te) => te.messageId);

    // Batch fetch users who linked the messages (include deleted)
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
        } as TaskUserDto,
      ]),
    );

    // Batch fetch messages from Microsoft Graph using the linker's messageId
    const messagesMap = await this.emailService.getMessagesByIds(userId, messageIds);

    // Fallback: For messages not found by messageId, try internetMessageId lookup
    // This enables cross-user access — when the requesting user is a participant
    // but the stored messageId belongs to a different user's mailbox
    const missingWithFallback = taskEmailsList.filter((te) => !messagesMap.has(te.messageId) && te.internetMessageId);

    if (missingWithFallback.length > 0) {
      this.logger.log(`Attempting internetMessageId fallback for ${missingWithFallback.length} message(s)`);

      const fallbackPromises = missingWithFallback.map(async (te) => {
        const fallbackMessage = await this.emailService.getMessageByInternetMessageId(userId, te.internetMessageId!);
        if (fallbackMessage) {
          messagesMap.set(te.messageId, fallbackMessage);
        }
      });

      await Promise.all(fallbackPromises);
    }

    // Transform all task emails
    const results: TaskEmailResponseDto[] = [];

    for (const taskEmail of taskEmailsList) {
      const linkedByUser = linkedByMap.get(taskEmail.linkedBy);
      const message = messagesMap.get(taskEmail.messageId);

      // Skip if user not found or message not available
      if (!linkedByUser) {
        this.logger.warn(`LinkedBy user not found for task email ${taskEmail.id}`);
        continue;
      }

      if (!message) {
        this.logger.warn(`Message ${taskEmail.messageId} not available for user, skipping`);
        continue;
      }

      // Transform message to DTO
      const messageDto: TaskEmailMessageDto = {
        id: message.id,
        conversationId: message.conversationId,
        subject: message.subject,
        from: {
          email: message.from.email,
          name: message.from.name,
        },
        bodyPreview: message.bodyPreview,
        body: message.body,
        isRead: message.isRead,
        hasAttachments: message.hasAttachments,
        importance: message.importance,
        receivedDateTime: message.receivedDateTime,
        sentDateTime: message.sentDateTime,
      };

      results.push({
        id: taskEmail.id,
        taskId: taskEmail.taskId,
        message: messageDto,
        linkedBy: linkedByUser,
        linkedAt: taskEmail.linkedAt,
        createdAt: taskEmail.createdAt,
        updatedAt: taskEmail.updatedAt,
      });
    }

    return results;
  }
}
