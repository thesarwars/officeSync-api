import { Injectable, NotFoundException, Inject } from '@nestjs/common';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import {
  ganttTasks,
  ganttLabelEvents,
  type GanttTask,
  type GanttLabelEvent,
} from './schema/gantt.schema';
import { tasks } from '../task/schema/task.schema';
import { taskStatuses } from '../settings/schema/settings.schema';
import { projectLabels } from '../settings/schema/settings.schema';
import {
  UpdateGanttTaskDurationDto,
  GanttTaskResponseDto,
  CreateGanttLabelEventDto,
  UpdateGanttLabelEventDto,
  GanttLabelEventResponseDto,
  GanttChartResponseDto,
  GanttLabelResponseDto,
  LabelEventDto,
} from './dto/gantt.dto';

/**
 * Gantt Service
 * Handles gantt chart data, task timeline management, and label events
 */
@Injectable()
export class GanttService {
  constructor(@Inject(DRIZZLE_CLIENT) private readonly db: Database) {}

  // ============================================================
  // Gantt Chart Data
  // ============================================================

  /**
   * Get complete gantt chart data for a project
   */
  async getGanttData(tenantId: string, projectId: string): Promise<GanttChartResponseDto> {
    // Get all gantt tasks with task details and status
    const ganttTasksData = await this.db
      .select({
        taskId: ganttTasks.taskId,
        name: tasks.name,
        statusName: taskStatuses.name,
        statusColor: taskStatuses.color,
        startTime: ganttTasks.startTime,
        endTime: ganttTasks.endTime,
      })
      .from(ganttTasks)
      .innerJoin(tasks, eq(ganttTasks.taskId, tasks.id))
      .leftJoin(taskStatuses, eq(tasks.statusId, taskStatuses.id))
      .where(
        and(
          eq(ganttTasks.tenantId, tenantId),
          eq(ganttTasks.projectId, projectId),
          isNull(ganttTasks.deletedAt),
          isNull(tasks.deletedAt),
        ),
      );

    // Get all label events with label details
    const labelEventsData = await this.db
      .select({
        eventId: ganttLabelEvents.id,
        labelId: ganttLabelEvents.labelId,
        labelName: projectLabels.name,
        labelColor: projectLabels.color,
        labelIcon: projectLabels.icon,
        activeFrom: ganttLabelEvents.activeFrom,
        activeTo: ganttLabelEvents.activeTo,
      })
      .from(ganttLabelEvents)
      .innerJoin(projectLabels, eq(ganttLabelEvents.labelId, projectLabels.id))
      .where(
        and(
          eq(ganttLabelEvents.tenantId, tenantId),
          eq(ganttLabelEvents.projectId, projectId),
          isNull(ganttLabelEvents.deletedAt),
          isNull(projectLabels.deletedAt),
        ),
      );

    // Group events by label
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
        activeTo: event.activeTo,
      });
    }

    return {
      projectId,
      tasks: ganttTasksData.map((task) => ({
        taskId: task.taskId,
        name: task.name,
        status: task.statusName || 'No Status',
        color: task.statusColor || '#808080',
        startTime: task.startTime,
        endTime: task.endTime,
      })),
      labels: Array.from(labelsMap.values()),
    };
  }

  // ============================================================
  // Task Duration Management
  // ============================================================

  /**
   * Update task duration in gantt chart and sync with task dates
   */
  async updateTaskDuration(
    tenantId: string,
    projectId: string,
    taskId: string,
    dto: UpdateGanttTaskDurationDto,
  ): Promise<GanttTaskResponseDto> {
    // Check if gantt task exists
    const [existing] = await this.db
      .select()
      .from(ganttTasks)
      .where(
        and(
          eq(ganttTasks.tenantId, tenantId),
          eq(ganttTasks.projectId, projectId),
          eq(ganttTasks.taskId, taskId),
          isNull(ganttTasks.deletedAt),
        ),
      );

    if (!existing) {
      throw new NotFoundException('Gantt task not found');
    }

    const startTime = new Date(dto.startTime);
    const endTime = new Date(dto.endTime);

    // Update both gantt task and the actual task dates in a transaction
    await this.db.transaction(async (tx) => {
      // Update gantt task duration
      await tx
        .update(ganttTasks)
        .set({
          startTime,
          endTime,
        })
        .where(eq(ganttTasks.id, existing.id));

      // Update the actual task's start_date and end_date
      await tx
        .update(tasks)
        .set({
          startDate: startTime.toISOString().split('T')[0], // Convert to date string (YYYY-MM-DD)
          endDate: endTime.toISOString().split('T')[0],
        })
        .where(eq(tasks.id, taskId));
    });

    // Fetch updated task with status info
    const [taskData] = await this.db
      .select({
        taskId: ganttTasks.taskId,
        name: tasks.name,
        statusName: taskStatuses.name,
        statusColor: taskStatuses.color,
        startTime: ganttTasks.startTime,
        endTime: ganttTasks.endTime,
      })
      .from(ganttTasks)
      .innerJoin(tasks, eq(ganttTasks.taskId, tasks.id))
      .leftJoin(taskStatuses, eq(tasks.statusId, taskStatuses.id))
      .where(eq(ganttTasks.id, existing.id));

    return {
      taskId: taskData.taskId,
      name: taskData.name,
      status: taskData.statusName || 'No Status',
      color: taskData.statusColor || '#808080',
      startTime: taskData.startTime,
      endTime: taskData.endTime,
    };
  }

  // ============================================================
  // Label Events Management
  // ============================================================

  /**
   * Create a label event for a project
   */
  async createLabelEvent(
    tenantId: string,
    projectId: string,
    userId: string,
    dto: CreateGanttLabelEventDto,
  ): Promise<GanttLabelEventResponseDto> {
    const [event] = await this.db
      .insert(ganttLabelEvents)
      .values({
        tenantId,
        projectId,
        labelId: dto.labelId,
        activeFrom: new Date(dto.activeFrom),
        activeTo: new Date(dto.activeTo),
        createdBy: userId,
      })
      .returning();

    return this.mapGanttLabelEventToDto(event);
  }

  /**
   * Get all label events for a specific label in a project
   */
  async getLabelEvents(
    tenantId: string,
    projectId: string,
    labelId: string,
  ): Promise<GanttLabelEventResponseDto[]> {
    const events = await this.db
      .select()
      .from(ganttLabelEvents)
      .where(
        and(
          eq(ganttLabelEvents.tenantId, tenantId),
          eq(ganttLabelEvents.projectId, projectId),
          eq(ganttLabelEvents.labelId, labelId),
          isNull(ganttLabelEvents.deletedAt),
        ),
      );

    return events.map((event) => this.mapGanttLabelEventToDto(event));
  }

  /**
   * Update a label event
   */
  async updateLabelEvent(
    tenantId: string,
    projectId: string,
    labelId: string,
    eventId: string,
    dto: UpdateGanttLabelEventDto,
  ): Promise<GanttLabelEventResponseDto> {
    // Check if event exists
    const [existing] = await this.db
      .select()
      .from(ganttLabelEvents)
      .where(
        and(
          eq(ganttLabelEvents.id, eventId),
          eq(ganttLabelEvents.tenantId, tenantId),
          eq(ganttLabelEvents.projectId, projectId),
          eq(ganttLabelEvents.labelId, labelId),
          isNull(ganttLabelEvents.deletedAt),
        ),
      );

    if (!existing) {
      throw new NotFoundException('Label event not found');
    }

    // Update the event
    const [updated] = await this.db
      .update(ganttLabelEvents)
      .set({
        ...(dto.activeFrom && { activeFrom: new Date(dto.activeFrom) }),
        ...(dto.activeTo && { activeTo: new Date(dto.activeTo) }),
      })
      .where(eq(ganttLabelEvents.id, eventId))
      .returning();

    return this.mapGanttLabelEventToDto(updated);
  }

  /**
   * Delete a label event
   */
  async deleteLabelEvent(
    tenantId: string,
    projectId: string,
    labelId: string,
    eventId: string,
  ): Promise<void> {
    // Check if event exists
    const [existing] = await this.db
      .select()
      .from(ganttLabelEvents)
      .where(
        and(
          eq(ganttLabelEvents.id, eventId),
          eq(ganttLabelEvents.tenantId, tenantId),
          eq(ganttLabelEvents.projectId, projectId),
          eq(ganttLabelEvents.labelId, labelId),
          isNull(ganttLabelEvents.deletedAt),
        ),
      );

    if (!existing) {
      throw new NotFoundException('Label event not found');
    }

    // Soft delete the event
    await this.db
      .update(ganttLabelEvents)
      .set({ deletedAt: new Date() })
      .where(eq(ganttLabelEvents.id, eventId));
  }

  // ============================================================
  // Mappers
  // ============================================================

  private mapGanttLabelEventToDto(event: GanttLabelEvent): GanttLabelEventResponseDto {
    return {
      id: event.id,
      projectId: event.projectId,
      labelId: event.labelId,
      activeFrom: event.activeFrom,
      activeTo: event.activeTo,
      createdBy: event.createdBy,
      createdAt: event.createdAt,
      updatedAt: event.updatedAt,
    };
  }
}
