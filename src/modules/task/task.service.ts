import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ConflictException,
  forwardRef,
  Logger,
} from '@nestjs/common';
import { eq, and, isNull, or, inArray, desc, asc, sql, ilike } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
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
} from './dto/task.dto';
import { users } from '../user/schema/user.schema';
import { teams } from '../team/schema/team.schema';
import { projects } from '../project/schema/project.schema';
import { taskLabels } from '../settings/schema/settings.schema';
import { taskLabelToggles } from '../settings/schema/toggles.schema';
import { TimelineLoggerService } from '../project/timeline-logger.service';

interface QueryParams {
  search?: string;
  statusId?: string;
  priority?: string;
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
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
  async create(tenantId: string, userId: string, createDto: CreateTaskDto): Promise<TaskResponseDto> {
    this.logger.log(`Creating task for tenant: ${tenantId}`);

    // Generate task identifier
    let taskIdentifier: string;

    if (createDto.projectId) {
      // Verify project exists and belongs to tenant
      const project = await this.projectService.findOne(tenantId, createDto.projectId);

      // Get next task number from task sequences
      const taskNumber = await this.getNextTaskNumber(createDto.projectId);
      taskIdentifier = `${project.identifier}-${taskNumber}`;
    } else {
      // Generate standalone task identifier using global sequence
      const taskNumber = await this.getNextTaskNumber(null);
      taskIdentifier = `TASK-${taskNumber}`;
    }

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

    // Create task
    const [task] = await this.db
      .insert(tasks)
      .values({
        tenantId,
        taskIdentifier,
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

    if (!task) {
      throw new BadRequestException('Failed to create task');
    }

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

    // Log to project timeline if task is linked to a project
    if (createDto.projectId) {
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

    // Send notifications to assignees
    if (task.assignees && task.assignees.length > 0) {
      const assigneesToNotify = task.assignees.filter((assigneeId) => assigneeId !== userId);
      if (assigneesToNotify.length > 0) {
        await this.notificationService.createBatch(tenantId, assigneesToNotify, NotificationType.TASK_ASSIGNED, {
          taskId: task.id,
          taskName: task.name,
          taskIdentifier,
          projectId: task.projectId,
          assignedBy: userId,
          message: `You have been assigned to task "${task.name}"`,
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
  private async getNextTaskNumber(projectId: string | null): Promise<number> {
    // Find or create sequence
    const [sequence] = await this.db
      .select()
      .from(taskSequences)
      .where(
        projectId
          ? and(eq(taskSequences.projectId, projectId), isNull(taskSequences.deletedAt))
          : and(isNull(taskSequences.projectId), isNull(taskSequences.deletedAt)),
      )
      .limit(1);

    if (sequence) {
      // Increment existing sequence
      const nextNumber = sequence.nextTaskNumber;

      await this.db
        .update(taskSequences)
        .set({
          nextTaskNumber: nextNumber + 1,
          updatedAt: new Date(),
        })
        .where(eq(taskSequences.id, sequence.id));

      return nextNumber;
    } else {
      // Create new sequence
      const [newSequence] = await this.db
        .insert(taskSequences)
        .values({
          projectId,
          nextTaskNumber: 2, // Next one will be 2
        })
        .returning();

      return 1; // First task number
    }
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

    const conditions = [eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)];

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

    // Otherwise, return all tasks (no pagination)
    const allTasks = await this.db.select().from(tasks).where(whereConditions);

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

    // Extract fileIds and labelIds before updating task
    const { fileIds, labelIds, ...taskUpdateData } = updateDto;

    const [updatedTask] = await this.db
      .update(tasks)
      .set({
        ...taskUpdateData,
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
          assignedBy: userId,
          message: `You have been assigned to task "${updatedTask.name}"`,
        });
        this.logger.log(`Sent task assignment notifications to ${newAssigneeIds.length} new assignee(s)`);

        // Emit WebSocket events for each new assignee
        for (const newAssigneeId of newAssigneeIds) {
          this.wsGateway.emitToTask(taskId, 'task:assigned', {
            taskId: updatedTask.id,
            projectId: updatedTask.projectId,
            userId: newAssigneeId,
            assignedBy: userId,
            timestamp: new Date().toISOString(),
          });

          // Also emit to project room if task belongs to a project
          if (updatedTask.projectId) {
            this.wsGateway.emitToProject(updatedTask.projectId, 'task:assigned', {
              taskId: updatedTask.id,
              projectId: updatedTask.projectId,
              userId: newAssigneeId,
              assignedBy: userId,
              timestamp: new Date().toISOString(),
            });
          }
        }
      }

      // Emit WebSocket events for removed assignees
      if (removedAssigneeIds.length > 0) {
        for (const removedAssigneeId of removedAssigneeIds) {
          this.wsGateway.emitToTask(taskId, 'task:unassigned', {
            taskId: updatedTask.id,
            projectId: updatedTask.projectId,
            userId: removedAssigneeId,
            unassignedBy: userId,
            timestamp: new Date().toISOString(),
          });

          // Also emit to project room
          if (updatedTask.projectId) {
            this.wsGateway.emitToProject(updatedTask.projectId, 'task:unassigned', {
              taskId: updatedTask.id,
              projectId: updatedTask.projectId,
              userId: removedAssigneeId,
              unassignedBy: userId,
              timestamp: new Date().toISOString(),
            });
          }
        }
        this.logger.log(`Removed ${removedAssigneeIds.length} assignee(s) from task`);
      }
    }

    // Send general update notification to existing assignees if significant changes
    const significantChanges: string[] = [];
    if (updateDto.name && updateDto.name !== existingTask.name) significantChanges.push('name');
    if (updateDto.statusId && updateDto.statusId !== existingTask.status?.id) significantChanges.push('status');
    if (updateDto.priority && updateDto.priority !== existingTask.priority) significantChanges.push('priority');
    if (updateDto.startDate || updateDto.endDate) significantChanges.push('dates');

    if (significantChanges.length > 0) {
      const allAssigneeIds = (existingTask.assignees?.map((a) => a.id) || []).filter(
        (id): id is string => !!id && id !== userId,
      );

      if (allAssigneeIds.length > 0) {
        await this.notificationService.createBatch(tenantId, allAssigneeIds, NotificationType.TASK_UPDATED, {
          taskId: updatedTask.id,
          taskName: updatedTask.name,
          taskIdentifier: updatedTask.taskIdentifier,
          projectId: updatedTask.projectId,
          changes: significantChanges,
          updatedBy: userId,
          message: `Task "${updatedTask.name}" has been updated`,
        });
        this.logger.log(`Sent task update notifications to ${allAssigneeIds.length} assignee(s)`);
      }

      // Emit WebSocket event for task updates
      this.wsGateway.emitToTask(taskId, 'task:updated', {
        taskId: updatedTask.id,
        projectId: updatedTask.projectId,
        changes: significantChanges,
        updatedBy: userId,
        timestamp: new Date().toISOString(),
      });

      // Also emit to project room if task belongs to a project
      if (updatedTask.projectId) {
        this.wsGateway.emitToProject(updatedTask.projectId, 'task:updated', {
          taskId: updatedTask.id,
          projectId: updatedTask.projectId,
          changes: significantChanges,
          updatedBy: userId,
          timestamp: new Date().toISOString(),
        });
      }

      // Emit specific status change event if status changed
      if (updateDto.statusId && updateDto.statusId !== existingTask.status?.id) {
        this.wsGateway.emitToTask(taskId, 'task:status-changed', {
          taskId: updatedTask.id,
          projectId: updatedTask.projectId,
          oldStatus: existingTask.status?.name || null,
          newStatus: updatedTask.statusId,
          updatedBy: userId,
          timestamp: new Date().toISOString(),
        });

        // Also emit to project room
        if (updatedTask.projectId) {
          this.wsGateway.emitToProject(updatedTask.projectId, 'task:status-changed', {
            taskId: updatedTask.id,
            projectId: updatedTask.projectId,
            oldStatus: existingTask.status?.name || null,
            newStatus: updatedTask.statusId,
            updatedBy: userId,
            timestamp: new Date().toISOString(),
          });
        }
      }
    }

    this.logger.log(`Task updated successfully: ${taskId}`);
    return this.transformToResponseDto(updatedTask);
  }

  /**
   * Soft delete a task
   */
  async remove(tenantId: string, taskId: string): Promise<void> {
    this.logger.log(`Soft deleting task: ${taskId} for tenant: ${tenantId}`);

    // Verify task exists and get its details
    const task = await this.findOne(tenantId, taskId);

    // Check if task has sub-tasks
    const subTasks = await this.findSubTasks(tenantId, taskId);
    if (subTasks.length > 0) {
      throw new BadRequestException('Cannot delete task with sub-tasks. Delete sub-tasks first.');
    }

    await this.db
      .update(tasks)
      .set({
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
    // Fetch project if projectId exists
    let project: TaskProjectDto | null = null;
    if (task.projectId) {
      const [projectData] = await this.db
        .select({
          id: projects.id,
          name: projects.name,
          identifier: projects.identifier,
          icon: projects.icon,
        })
        .from(projects)
        .where(and(eq(projects.id, task.projectId), isNull(projects.deletedAt)))
        .limit(1);
      project = projectData || null;
    }

    // Fetch parent task identifier if parentTaskId exists
    let parentTaskIdentifier: string | null = null;
    if (task.parentTaskId) {
      const [parentTaskData] = await this.db
        .select({
          taskIdentifier: tasks.taskIdentifier,
        })
        .from(tasks)
        .where(and(eq(tasks.id, task.parentTaskId), isNull(tasks.deletedAt)))
        .limit(1);
      parentTaskIdentifier = parentTaskData?.taskIdentifier || null;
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

    // Fetch team if teamId exists
    let team: TaskTeamDto | null = null;
    if (task.teamId) {
      const [teamData] = await this.db
        .select({
          id: teams.id,
          name: teams.name,
          identifier: teams.identifier,
          icon: teams.icon,
        })
        .from(teams)
        .where(and(eq(teams.id, task.teamId), isNull(teams.deletedAt)))
        .limit(1);
      team = teamData || null;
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

    // Fetch assignees (all user IDs in the assignees array)
    let assigneesList: TaskUserDto[] = [];
    if (task.assignees && task.assignees.length > 0) {
      const assigneesData = await this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
        })
        .from(users)
        .where(and(inArray(users.id, task.assignees), isNull(users.deletedAt)));
      assigneesList = assigneesData.map((assignee) => ({
        ...assignee,
        assignedProjectsCount: projectCounts.get(assignee.id) || 0,
        assignedTasksCount: taskCounts.get(assignee.id) || 0,
      }));
    }

    // Fetch creator (createdBy)
    const [creatorData] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(eq(users.id, task.createdBy), isNull(users.deletedAt)))
      .limit(1);

    if (!creatorData) {
      throw new NotFoundException('Task creator not found');
    }

    const creator: TaskUserDto = {
      ...creatorData,
      assignedProjectsCount: projectCounts.get(creatorData.id) || 0,
      assignedTasksCount: taskCounts.get(creatorData.id) || 0,
    };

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
      parentTaskIdentifier,
      status,
      team,
      assignees: assigneesList,
      createdBy: creator,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      activeLabels,
      subTaskCount,
    };
  }

  /**
   * Transform task emails to DTOs with message data (batch optimized)
   * Fetches messages from Microsoft Graph and user data
   */
  private async transformTaskEmailsToDtos(taskEmails: TaskEmail[], userId: string): Promise<TaskEmailResponseDto[]> {
    if (taskEmails.length === 0) {
      return [];
    }

    // Collect unique linkedBy user IDs and messageIds
    const linkedByIds = [...new Set(taskEmails.map((te) => te.linkedBy))];
    const messageIds = taskEmails.map((te) => te.messageId);

    // Batch fetch users who linked the messages
    const linkedByUsersData = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(inArray(users.id, linkedByIds), isNull(users.deletedAt)));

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
          ...u,
          assignedProjectsCount: projectCounts.get(u.id) || 0,
          assignedTasksCount: taskCounts.get(u.id) || 0,
        } as TaskUserDto,
      ]),
    );

    // Batch fetch messages from Microsoft Graph
    const messagesMap = await this.emailService.getMessagesByIds(userId, messageIds);

    // Transform all task emails
    const results: TaskEmailResponseDto[] = [];

    for (const taskEmail of taskEmails) {
      const linkedByUser = linkedByMap.get(taskEmail.linkedBy);
      const message = messagesMap.get(taskEmail.messageId);

      // Skip if user not found or message not available
      if (!linkedByUser) {
        this.logger.warn(`LinkedBy user not found for task email ${taskEmail.id}`);
        continue;
      }

      if (!message) {
        this.logger.warn(`Message ${taskEmail.messageId} not available, skipping`);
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
