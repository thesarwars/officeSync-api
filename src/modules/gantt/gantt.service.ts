import { Injectable, NotFoundException, BadRequestException, Inject, Logger } from '@nestjs/common';
import { EntitlementsService } from '../billing/entitlements.service';
import { eq, and, isNull, inArray } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { tasks } from '../task/schema/task.schema';
import { projects } from '../project/schema/project.schema';
import { taskStatuses, projectStatuses, projectLabels } from '../settings/schema/settings.schema';
import { projectLabelToggles, taskLabelToggles } from '../settings/schema/toggles.schema';
import { taskLabels } from '../settings/schema/settings.schema';
import { users } from '../user/schema/user.schema';
import {
  UpdateGanttTaskDurationDto,
  GanttTaskResponseDto,
  CreateGanttLabelEventDto,
  UpdateGanttLabelEventDto,
  GanttLabelEventResponseDto,
  GanttChartResponseDto,
  GanttLabelResponseDto,
  GanttProjectDto,
  LabelEventDto,
  TaskGanttChartResponseDto,
  TaskGanttTaskDto,
  TaskGanttSubTaskDto,
} from './dto/gantt.dto';

/**
 * Gantt Service
 * Handles gantt chart data, task timeline management, and label events
 */
@Injectable()
export class GanttService {
  private readonly logger = new Logger(GanttService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * Verify that a project exists and belongs to the tenant
   *
   * Mirrors ProjectLabelToggleService.verifyProjectBelongsToTenant. The label
   * event methods below look up toggles by project id alone, so without this
   * the caller's tenant is never consulted.
   */
  private async verifyProjectBelongsToTenant(tenantId: string, projectId: string): Promise<void> {
    const [project] = await this.db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId), isNull(projects.deletedAt)))
      .limit(1);

    if (!project) {
      throw new NotFoundException(`Project with ID ${projectId} not found or does not belong to this tenant`);
    }
  }

  /**
   * Verify that a task exists and belongs to the tenant
   *
   * Mirrors TaskLabelToggleService.verifyTaskBelongsToTenant.
   */
  private async verifyTaskBelongsToTenant(tenantId: string, taskId: string): Promise<void> {
    const [task] = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!task) {
      throw new NotFoundException(`Task with ID ${taskId} not found or does not belong to this tenant`);
    }
  }

  // ============================================================
  // Gantt Chart Data
  // ============================================================

  /**
   * Get complete gantt chart data for a project
   * Fetches real-time data from tasks and project_label_toggles tables
   */
  async getGanttData(tenantId: string, projectId: string): Promise<GanttChartResponseDto> {
    this.logger.log(`Getting gantt data for project: ${projectId}`);

    // Feature gate (EPIC-03): the gantt view is plan-controlled via ganttEnabled.
    await this.entitlements.assertFeature(tenantId, 'ganttEnabled');

    // Fetch project with status details
    const [projectData] = await this.db
      .select({
        projectId: projects.id,
        projectName: projects.name,
        identifier: projects.identifier,
        statusName: projectStatuses.name,
        statusColor: projectStatuses.color,
        startDate: projects.startDate,
        endDate: projects.endDate,
      })
      .from(projects)
      .leftJoin(projectStatuses, and(eq(projects.statusId, projectStatuses.id), isNull(projectStatuses.deletedAt)))
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId), isNull(projects.deletedAt)))
      .limit(1);

    if (!projectData) {
      throw new NotFoundException('Project not found');
    }

    // Get parent tasks only (no sub-tasks) for this project with status details
    const tasksData = await this.db
      .select({
        taskId: tasks.id,
        name: tasks.name,
        taskIdentifier: tasks.taskIdentifier,
        statusName: taskStatuses.name,
        statusColor: taskStatuses.color,
        startDate: tasks.startDate,
        endDate: tasks.endDate,
      })
      .from(tasks)
      .leftJoin(taskStatuses, and(eq(tasks.statusId, taskStatuses.id), isNull(taskStatuses.deletedAt)))
      .where(
        and(
          eq(tasks.tenantId, tenantId),
          eq(tasks.projectId, projectId),
          isNull(tasks.parentTaskId),
          isNull(tasks.deletedAt),
        ),
      );

    // Batch-fetch task labels for all parent tasks
    const taskIds = tasksData.filter((t) => t.startDate).map((t) => t.taskId);
    const taskLabelsMap = await this.batchFetchTaskLabels(taskIds);

    // Get all label toggle events for this project
    const labelEventsData = await this.db
      .select({
        eventId: projectLabelToggles.id,
        labelId: projectLabelToggles.labelId,
        labelName: projectLabels.name,
        labelColor: projectLabels.color,
        labelIcon: projectLabels.icon,
        activeFrom: projectLabelToggles.activeFrom,
        activeTo: projectLabelToggles.activeTo,
      })
      .from(projectLabelToggles)
      .innerJoin(projectLabels, eq(projectLabelToggles.labelId, projectLabels.id))
      .where(
        and(
          eq(projectLabelToggles.projectId, projectId),
          isNull(projectLabelToggles.deletedAt),
          isNull(projectLabels.deletedAt),
        ),
      );

    // Group project label events by label
    const labelsMap = new Map<string, GanttLabelResponseDto>();
    for (const event of labelEventsData) {
      if (!labelsMap.has(event.labelId)) {
        labelsMap.set(event.labelId, {
          labelId: event.labelId,
          name: event.labelName,
          color: event.labelColor,
          icon: event.labelIcon,
          events: [],
        });
      }
      labelsMap.get(event.labelId)!.events.push({
        eventId: event.eventId,
        activeFrom: event.activeFrom,
        activeTo: event.activeTo || null,
      });
    }

    return {
      project: {
        id: projectData.projectId,
        name: projectData.projectName,
        status: projectData.statusName || 'No Status',
        color: projectData.statusColor || '#808080',
        identifier: projectData.identifier,
        startDate: projectData.startDate,
        endDate: projectData.endDate,
      },
      tasks: tasksData
        .filter((task) => task.startDate)
        .map((task) => ({
          taskId: task.taskId,
          name: task.name,
          status: task.statusName || 'No Status',
          color: task.statusColor || '#808080',
          taskIdentifier: task.taskIdentifier,
          startTime: new Date(`${task.startDate}T00:00:00Z`),
          endTime: task.endDate ? new Date(`${task.endDate}T23:59:59Z`) : null,
          labels: taskLabelsMap.get(task.taskId) || [],
        })),
      labels: Array.from(labelsMap.values()),
    };
  }

  // ============================================================
  // Task Duration Management
  // ============================================================

  /**
   * Update task duration directly in tasks table
   * Validates that task belongs to the specified project (if provided) and tenant
   */
  async updateTaskDuration(
    tenantId: string,
    projectId: string | null,
    taskId: string,
    dto: UpdateGanttTaskDurationDto,
  ): Promise<GanttTaskResponseDto> {
    this.logger.log(`Updating task duration for task: ${taskId}`);

    // Validate that at least one field is provided
    if (!dto.startTime && !dto.endTime) {
      throw new BadRequestException('At least one of startTime or endTime must be provided');
    }

    // Build WHERE conditions based on whether projectId is provided
    const whereConditions = [eq(tasks.id, taskId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)];

    // If projectId is provided, verify task belongs to that project
    if (projectId) {
      whereConditions.push(eq(tasks.projectId, projectId));
    }

    // Verify task exists and belongs to tenant (and project if specified)
    const [task] = await this.db
      .select()
      .from(tasks)
      .where(and(...whereConditions))
      .limit(1);

    if (!task) {
      const errorMsg = projectId ? 'Task not found or does not belong to this project' : 'Task not found';
      throw new NotFoundException(errorMsg);
    }

    // Build update object - only update fields that are provided
    const updateData: any = {
      updatedAt: new Date(),
    };

    if (dto.startTime) {
      const startTime = new Date(dto.startTime);
      updateData.startDate = startTime.toISOString().split('T')[0]; // Convert to date string (YYYY-MM-DD)
    }

    if (dto.endTime) {
      const endTime = new Date(dto.endTime);
      updateData.endDate = endTime.toISOString().split('T')[0];
    }

    // Update task's dates
    await this.db.update(tasks).set(updateData).where(eq(tasks.id, taskId));

    // Fetch updated task with status info
    const [taskData] = await this.db
      .select({
        taskId: tasks.id,
        name: tasks.name,
        taskIdentifier: tasks.taskIdentifier,
        statusName: taskStatuses.name,
        statusColor: taskStatuses.color,
        startDate: tasks.startDate,
        endDate: tasks.endDate,
      })
      .from(tasks)
      .leftJoin(taskStatuses, eq(tasks.statusId, taskStatuses.id))
      .where(eq(tasks.id, taskId));

    // Fetch labels for this task
    const taskLabelsMap = await this.batchFetchTaskLabels([taskData.taskId]);

    return {
      taskId: taskData.taskId,
      name: taskData.name,
      status: taskData.statusName || 'No Status',
      color: taskData.statusColor || '#808080',
      taskIdentifier: taskData.taskIdentifier,
      startTime: new Date(`${taskData.startDate}T00:00:00Z`),
      endTime: taskData.endDate ? new Date(`${taskData.endDate}T23:59:59Z`) : null,
      labels: taskLabelsMap.get(taskData.taskId) || [],
    };
  }

  // ============================================================
  // Label Events Management
  // ============================================================

  /**
   * Update a label event directly in project_label_toggles table
   * If setting activeTo, also sets isActive=false and deactivatedBy
   */
  async updateLabelEvent(
    tenantId: string,
    projectId: string,
    labelId: string,
    eventId: string,
    userId: string,
    dto: UpdateGanttLabelEventDto,
  ): Promise<void> {
    this.logger.log(`Updating label event ${eventId} for project: ${projectId}`);

    await this.verifyProjectBelongsToTenant(tenantId, projectId);

    // Validate that at least one field is provided
    if (!dto.activeFrom && !dto.activeTo) {
      throw new BadRequestException('At least one of activeFrom or activeTo must be provided');
    }

    // Verify the toggle record exists
    const [existing] = await this.db
      .select()
      .from(projectLabelToggles)
      .where(
        and(
          eq(projectLabelToggles.id, eventId),
          eq(projectLabelToggles.projectId, projectId),
          eq(projectLabelToggles.labelId, labelId),
          isNull(projectLabelToggles.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Label event not found');
    }

    // Build update object
    const updateData: any = {
      updatedAt: new Date(),
    };

    if (dto.activeFrom) {
      updateData.activeFrom = new Date(dto.activeFrom);
    }

    if (dto.activeTo) {
      updateData.activeTo = new Date(dto.activeTo);
      updateData.isActive = false;
      updateData.deactivatedBy = userId;
    }

    // Update the toggle record
    await this.db.update(projectLabelToggles).set(updateData).where(eq(projectLabelToggles.id, eventId));
  }

  /**
   * Delete a label event from project_label_toggles
   * Soft deletes the record and if currently active, sets isActive=false, activeTo, and deactivatedBy
   */
  async deleteLabelEvent(
    tenantId: string,
    projectId: string,
    labelId: string,
    eventId: string,
    userId: string,
  ): Promise<void> {
    this.logger.log(`Deleting label event ${eventId} for project: ${projectId}`);

    await this.verifyProjectBelongsToTenant(tenantId, projectId);

    // Verify the toggle record exists
    const [existing] = await this.db
      .select()
      .from(projectLabelToggles)
      .where(
        and(
          eq(projectLabelToggles.id, eventId),
          eq(projectLabelToggles.projectId, projectId),
          eq(projectLabelToggles.labelId, labelId),
          isNull(projectLabelToggles.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Label event not found');
    }

    // Build update object for soft delete
    const updateData: any = {
      deletedAt: new Date(),
      updatedAt: new Date(),
    };

    // If the label is currently active, deactivate it
    if (existing.isActive) {
      updateData.isActive = false;
      updateData.activeTo = new Date();
      updateData.deactivatedBy = userId;
    }

    // Soft delete the toggle record
    await this.db.update(projectLabelToggles).set(updateData).where(eq(projectLabelToggles.id, eventId));
  }

  // ============================================================
  // Task Gantt Methods
  // ============================================================

  /**
   * Get gantt chart data for a single task
   * Returns the task, its sub-tasks, and label toggle history
   */
  async getTaskGanttData(tenantId: string, taskId: string): Promise<TaskGanttChartResponseDto> {
    this.logger.log(`Getting gantt data for task: ${taskId}`);

    // Feature gate (EPIC-03): the gantt view is plan-controlled via ganttEnabled.
    await this.entitlements.assertFeature(tenantId, 'ganttEnabled');

    // Get task details with status
    const [taskData] = await this.db
      .select({
        taskId: tasks.id,
        name: tasks.name,
        taskIdentifier: tasks.taskIdentifier,
        parentTaskId: tasks.parentTaskId,
        statusName: taskStatuses.name,
        statusColor: taskStatuses.color,
        startDate: tasks.startDate,
        endDate: tasks.endDate,
      })
      .from(tasks)
      .leftJoin(taskStatuses, and(eq(tasks.statusId, taskStatuses.id), isNull(taskStatuses.deletedAt)))
      .where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!taskData) {
      throw new NotFoundException('Task not found');
    }

    if (!taskData.startDate) {
      throw new BadRequestException('Task has no start date and cannot be displayed on a gantt chart');
    }

    // Get all label toggle events for this task
    const labelEventsData = await this.db
      .select({
        eventId: taskLabelToggles.id,
        labelId: taskLabelToggles.labelId,
        labelName: taskLabels.name,
        labelColor: taskLabels.color,
        labelIcon: taskLabels.icon,
        activeFrom: taskLabelToggles.activeFrom,
        activeTo: taskLabelToggles.activeTo,
      })
      .from(taskLabelToggles)
      .innerJoin(taskLabels, eq(taskLabelToggles.labelId, taskLabels.id))
      .where(
        and(eq(taskLabelToggles.taskId, taskId), isNull(taskLabelToggles.deletedAt), isNull(taskLabels.deletedAt)),
      );

    // Group events by label for the queried task
    const labelsMap = new Map<string, GanttLabelResponseDto>();
    for (const event of labelEventsData) {
      if (!labelsMap.has(event.labelId)) {
        labelsMap.set(event.labelId, {
          labelId: event.labelId,
          name: event.labelName,
          color: event.labelColor,
          icon: event.labelIcon,
          events: [],
        });
      }
      labelsMap.get(event.labelId)!.events.push({
        eventId: event.eventId,
        activeFrom: event.activeFrom,
        activeTo: event.activeTo || null,
      });
    }

    // Fetch sub-tasks for this task
    const subtasksData = await this.db
      .select({
        taskId: tasks.id,
        name: tasks.name,
        taskIdentifier: tasks.taskIdentifier,
        parentTaskId: tasks.parentTaskId,
        statusName: taskStatuses.name,
        statusColor: taskStatuses.color,
        startDate: tasks.startDate,
        endDate: tasks.endDate,
      })
      .from(tasks)
      .leftJoin(taskStatuses, and(eq(tasks.statusId, taskStatuses.id), isNull(taskStatuses.deletedAt)))
      .where(and(eq(tasks.parentTaskId, taskId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)));

    // Batch-fetch labels for all sub-tasks
    const subTaskIds = subtasksData.filter((st) => st.startDate).map((st) => st.taskId);
    const subTaskLabelsMap = await this.batchFetchTaskLabels(subTaskIds);

    // Build task object
    const taskObj: TaskGanttTaskDto = {
      id: taskData.taskId,
      name: taskData.name,
      status: taskData.statusName || 'No Status',
      color: taskData.statusColor || '#808080',
      taskIdentifier: taskData.taskIdentifier,
      startTime: new Date(`${taskData.startDate}T00:00:00Z`),
      endTime: taskData.endDate ? new Date(`${taskData.endDate}T23:59:59Z`) : null,
      isSubTask: !!taskData.parentTaskId,
      parentTaskId: taskData.parentTaskId || '',
    };

    // Build sub-tasks array
    const subTasks: TaskGanttSubTaskDto[] = subtasksData
      .filter((st) => st.startDate)
      .map((st) => ({
        taskId: st.taskId,
        name: st.name,
        status: st.statusName || 'No Status',
        color: st.statusColor || '#808080',
        taskIdentifier: st.taskIdentifier,
        startTime: new Date(`${st.startDate}T00:00:00Z`),
        endTime: st.endDate ? new Date(`${st.endDate}T23:59:59Z`) : null,
        parentTaskId: st.parentTaskId || '',
        labels: subTaskLabelsMap.get(st.taskId) || [],
      }));

    return {
      task: taskObj,
      subTasks,
      labels: Array.from(labelsMap.values()),
    };
  }

  /**
   * Update task label event directly in task_label_toggles table
   */
  async updateTaskLabelEvent(
    tenantId: string,
    taskId: string,
    labelId: string,
    eventId: string,
    userId: string,
    dto: UpdateGanttLabelEventDto,
  ): Promise<void> {
    this.logger.log(`Updating label event ${eventId} for task: ${taskId}`);

    await this.verifyTaskBelongsToTenant(tenantId, taskId);

    // Validate that at least one field is provided
    if (!dto.activeFrom && !dto.activeTo) {
      throw new BadRequestException('At least one of activeFrom or activeTo must be provided');
    }

    // Verify the toggle record exists
    const [existing] = await this.db
      .select()
      .from(taskLabelToggles)
      .where(
        and(
          eq(taskLabelToggles.id, eventId),
          eq(taskLabelToggles.taskId, taskId),
          eq(taskLabelToggles.labelId, labelId),
          isNull(taskLabelToggles.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Label event not found');
    }

    // Build update object
    const updateData: any = {
      updatedAt: new Date(),
    };

    if (dto.activeFrom) {
      updateData.activeFrom = new Date(dto.activeFrom);
    }

    if (dto.activeTo) {
      updateData.activeTo = new Date(dto.activeTo);
      updateData.isActive = false;
      updateData.deactivatedBy = userId;
    }

    // Update the toggle record
    await this.db.update(taskLabelToggles).set(updateData).where(eq(taskLabelToggles.id, eventId));
  }

  /**
   * Delete task label event from task_label_toggles
   */
  async deleteTaskLabelEvent(
    tenantId: string,
    taskId: string,
    labelId: string,
    eventId: string,
    userId: string,
  ): Promise<void> {
    this.logger.log(`Deleting label event ${eventId} for task: ${taskId}`);

    await this.verifyTaskBelongsToTenant(tenantId, taskId);

    // Verify the toggle record exists
    const [existing] = await this.db
      .select()
      .from(taskLabelToggles)
      .where(
        and(
          eq(taskLabelToggles.id, eventId),
          eq(taskLabelToggles.taskId, taskId),
          eq(taskLabelToggles.labelId, labelId),
          isNull(taskLabelToggles.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Label event not found');
    }

    // Build update object for soft delete
    const updateData: any = {
      deletedAt: new Date(),
      updatedAt: new Date(),
    };

    // If the label is currently active, deactivate it
    if (existing.isActive) {
      updateData.isActive = false;
      updateData.activeTo = new Date();
      updateData.deactivatedBy = userId;
    }

    // Soft delete the toggle record
    await this.db.update(taskLabelToggles).set(updateData).where(eq(taskLabelToggles.id, eventId));
  }

  // ============================================================
  // Private Helpers
  // ============================================================

  /**
   * Batch-fetch task labels for multiple tasks in a single query
   * Returns a Map of taskId -> GanttLabelResponseDto[]
   */
  private async batchFetchTaskLabels(taskIds: string[]): Promise<Map<string, GanttLabelResponseDto[]>> {
    const result = new Map<string, GanttLabelResponseDto[]>();

    if (taskIds.length === 0) {
      return result;
    }

    const labelEventsData = await this.db
      .select({
        taskId: taskLabelToggles.taskId,
        eventId: taskLabelToggles.id,
        labelId: taskLabelToggles.labelId,
        labelName: taskLabels.name,
        labelColor: taskLabels.color,
        labelIcon: taskLabels.icon,
        activeFrom: taskLabelToggles.activeFrom,
        activeTo: taskLabelToggles.activeTo,
      })
      .from(taskLabelToggles)
      .innerJoin(taskLabels, eq(taskLabelToggles.labelId, taskLabels.id))
      .where(
        and(
          inArray(taskLabelToggles.taskId, taskIds),
          isNull(taskLabelToggles.deletedAt),
          isNull(taskLabels.deletedAt),
        ),
      );

    // Group by taskId -> labelId -> events
    for (const event of labelEventsData) {
      if (!result.has(event.taskId)) {
        result.set(event.taskId, []);
      }

      const taskLabelsList = result.get(event.taskId)!;
      let labelEntry = taskLabelsList.find((l) => l.labelId === event.labelId);

      if (!labelEntry) {
        labelEntry = {
          labelId: event.labelId,
          name: event.labelName,
          color: event.labelColor,
          icon: event.labelIcon,
          events: [],
        };
        taskLabelsList.push(labelEntry);
      }

      labelEntry.events.push({
        eventId: event.eventId,
        activeFrom: event.activeFrom,
        activeTo: event.activeTo || null,
      });
    }

    return result;
  }
}
