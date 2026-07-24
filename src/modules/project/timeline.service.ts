import { Injectable, Inject, NotFoundException, Logger } from '@nestjs/common';
import { eq, and, isNull, desc, sql, inArray } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { projects } from './schema/project.schema';
import { projectTimelines } from './schema/project-timeline.schema';
import { comments, notes, files, projectUpdates } from '../content/schema/content.schema';
import { tasks } from '../task/schema/task.schema';
import { users } from '../user/schema/user.schema';
import { taskStatuses, projectUpdateTypes } from '../settings/schema/settings.schema';
import { TimelineEventDto, TimelineResponseDto, TimelineQueryDto } from './dto/timeline.dto';
import { EntitlementsService } from '../billing/entitlements.service';
import { historyCutoff } from '../billing/history-cutoff.util';

/**
 * Timeline Service
 * Fetches project timeline from denormalized project_timelines table
 * and hydrates with full entity data on-demand
 */
@Injectable()
export class TimelineService {
  private readonly logger = new Logger(TimelineService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * Get project timeline with pagination
   * Queries denormalized table for fast performance
   */
  async getProjectTimeline(tenantId: string, projectId: string, query: TimelineQueryDto): Promise<TimelineResponseDto> {
    this.logger.log(`Fetching timeline for project: ${projectId}`);

    const page = query.page || 1;
    const limit = Math.min(query.limit || 20, 100);
    const offset = (page - 1) * limit;

    // Verify project exists
    const [project] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId), isNull(projects.deletedAt)))
      .limit(1);

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    // History window (EPIC-03): the timeline is a denormalized feed of the same
    // content the history limit hides (comments/notes/files/updates), so it gets
    // the same cutoff — on eventTimestamp — for both the page and the count.
    const cutoff = await this.entitlements.getHistoryCutoff(tenantId);
    const timelineWhere = and(
      eq(projectTimelines.projectId, projectId),
      eq(projectTimelines.tenantId, tenantId),
      isNull(projectTimelines.deletedAt),
      historyCutoff(projectTimelines.eventTimestamp, cutoff),
    );

    // Query timeline events from denormalized table (FAST!)
    const timelineEvents = await this.db
      .select()
      .from(projectTimelines)
      .where(timelineWhere)
      .orderBy(desc(projectTimelines.eventTimestamp), desc(projectTimelines.id))
      .limit(limit)
      .offset(offset);

    // Get total count (same history window)
    const [{ count }] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(projectTimelines)
      .where(timelineWhere);

    const total = Number(count);

    // Hydrate with full entity data
    const events = await this.hydrateTimelineEvents(timelineEvents);

    return {
      events,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page < Math.ceil(total / limit),
        hasPreviousPage: page > 1,
      },
    };
  }

  /**
   * Hydrate timeline events with full entity data
   * Uses batch queries to avoid N+1 problem
   */
  private async hydrateTimelineEvents(timelineEvents: any[]): Promise<TimelineEventDto[]> {
    if (timelineEvents.length === 0) {
      return [];
    }

    // Group entity IDs by type
    const updateIds = timelineEvents.filter((e) => e.entityType === 'project_update').map((e) => e.entityId);
    const commentIds = timelineEvents.filter((e) => e.entityType === 'comment').map((e) => e.entityId);
    const noteIds = timelineEvents.filter((e) => e.entityType === 'note').map((e) => e.entityId);
    const fileIds = timelineEvents.filter((e) => e.entityType === 'file').map((e) => e.entityId);
    const taskIds = timelineEvents.filter((e) => e.entityType === 'task').map((e) => e.entityId);
    const actorIds = [...new Set(timelineEvents.map((e) => e.actorId))];

    // Batch fetch all entities in parallel (filter out soft-deleted items)
    const [updatesData, commentsData, notesData, filesData, tasksData, actorsData] = await Promise.all([
      updateIds.length > 0
        ? this.db
            .select()
            .from(projectUpdates)
            .where(and(inArray(projectUpdates.id, updateIds), isNull(projectUpdates.deletedAt)))
        : ([] as (typeof projectUpdates.$inferSelect)[]),
      commentIds.length > 0
        ? this.db
            .select()
            .from(comments)
            .where(and(inArray(comments.id, commentIds), isNull(comments.deletedAt)))
        : ([] as (typeof comments.$inferSelect)[]),
      noteIds.length > 0
        ? this.db
            .select()
            .from(notes)
            .where(and(inArray(notes.id, noteIds), isNull(notes.deletedAt)))
        : ([] as (typeof notes.$inferSelect)[]),
      fileIds.length > 0
        ? this.db
            .select()
            .from(files)
            .where(and(inArray(files.id, fileIds), isNull(files.deletedAt)))
        : ([] as (typeof files.$inferSelect)[]),
      taskIds.length > 0
        ? this.db
            .select()
            .from(tasks)
            .where(and(inArray(tasks.id, taskIds), isNull(tasks.deletedAt)))
        : ([] as (typeof tasks.$inferSelect)[]),
      this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
        })
        .from(users)
        .where(and(inArray(users.id, actorIds), isNull(users.deletedAt))),
    ]);

    // Fetch related data for updates (update types, files) and tasks (statuses)
    const updateTypeIds = [...new Set(updatesData.map((u) => u.updateTypeId))].filter(Boolean);
    const taskStatusIds = [...new Set(tasksData.map((t) => t.statusId))].filter(Boolean) as string[];
    const projectUpdateIds = updatesData.map((u) => u.id);

    const [updateTypesData, taskStatusesData, updateFilesData] = await Promise.all([
      updateTypeIds.length > 0
        ? this.db.select().from(projectUpdateTypes).where(inArray(projectUpdateTypes.id, updateTypeIds))
        : ([] as (typeof projectUpdateTypes.$inferSelect)[]),
      taskStatusIds.length > 0
        ? this.db.select().from(taskStatuses).where(inArray(taskStatuses.id, taskStatusIds))
        : ([] as (typeof taskStatuses.$inferSelect)[]),
      projectUpdateIds.length > 0
        ? this.db
            .select()
            .from(files)
            .where(and(inArray(files.projectUpdateId, projectUpdateIds), isNull(files.deletedAt)))
        : ([] as (typeof files.$inferSelect)[]),
    ]);

    // Create lookup maps for fast access
    const updateMap = new Map(updatesData.map((u) => [u.id, u]));
    const commentMap = new Map(commentsData.map((c) => [c.id, c]));
    const noteMap = new Map(notesData.map((n) => [n.id, n]));
    const fileMap = new Map(filesData.map((f) => [f.id, f]));
    const taskMap = new Map(tasksData.map((t) => [t.id, t]));
    const actorMap = new Map(actorsData.map((a) => [a.id, a]));
    const updateTypeMap = new Map(updateTypesData.map((ut) => [ut.id, ut]));
    const taskStatusMap = new Map(taskStatusesData.map((ts) => [ts.id, ts]));

    // Group files by project update ID
    const updateFilesMap = new Map<string, (typeof files.$inferSelect)[]>();
    updateFilesData.forEach((file) => {
      if (file.projectUpdateId) {
        if (!updateFilesMap.has(file.projectUpdateId)) {
          updateFilesMap.set(file.projectUpdateId, []);
        }
        updateFilesMap.get(file.projectUpdateId)!.push(file);
      }
    });

    // Fetch uploaders for update files
    const updateFileUploaderIds = [...new Set(updateFilesData.map((f) => f.uploaderId))];
    const updateFileUploadersData =
      updateFileUploaderIds.length > 0
        ? await this.db
            .select({
              id: users.id,
              displayName: users.displayName,
              email: users.email,
              avatarUrl: users.avatarUrl,
              role: users.role,
            })
            .from(users)
            .where(inArray(users.id, updateFileUploaderIds))
        : [];
    const updateFileUploaderMap = new Map(updateFileUploadersData.map((u) => [u.id, u]));

    // Fetch assignees for tasks
    const allAssigneeIds = [...new Set(tasksData.flatMap((t) => t.assignees || []))];
    const assigneesData =
      allAssigneeIds.length > 0
        ? await this.db
            .select({
              id: users.id,
              displayName: users.displayName,
              email: users.email,
              avatarUrl: users.avatarUrl,
              role: users.role,
            })
            .from(users)
            .where(inArray(users.id, allAssigneeIds))
        : [];
    const assigneeMap = new Map(assigneesData.map((u) => [u.id, u]));

    // Transform to response DTOs
    return timelineEvents.map((event) => {
      const baseEvent: TimelineEventDto = {
        id: event.id,
        eventType: event.eventType,
        timestamp: event.eventTimestamp,
      };

      // Add the appropriate payload based on entity type
      if (event.entityType === 'project_update') {
        const update = updateMap.get(event.entityId);
        const updateType = update ? updateTypeMap.get(update.updateTypeId) : undefined;
        if (update && updateType) {
          // Get files attached to this update
          const updateFiles = updateFilesMap.get(update.id) || [];
          const transformedFiles = updateFiles.map((file) => ({
            id: file.id,
            uploader: updateFileUploaderMap.get(file.uploaderId)!,
            originalName: file.originalName || 'unnamed',
            url: file.url,
            key: file.key,
            bucket: file.bucket,
            sizeBytes: file.sizeBytes,
            mimeType: file.mimeType,
            metadata: file.metadata || undefined,
            source: file.source || 'other',
            createdAt: file.createdAt,
            updatedAt: file.updatedAt,
          }));

          baseEvent.update = {
            id: update.id,
            projectId: update.projectId,
            updateType: {
              id: updateType.id,
              name: updateType.name,
              icon: updateType.icon,
              color: updateType.color,
            },
            author: actorMap.get(event.actorId)!,
            body: update.body,
            files: transformedFiles,
            createdAt: update.createdAt,
            updatedAt: update.updatedAt,
          };
        }
      } else if (event.entityType === 'comment') {
        const comment = commentMap.get(event.entityId);
        if (comment) {
          baseEvent.comment = {
            id: comment.id,
            entityType: comment.entityType,
            entityId: comment.entityId,
            author: actorMap.get(event.actorId)!,
            parentId: comment.parentId,
            body: comment.body,
            mentions: [], // Mentions will be hydrated if needed
            createdAt: comment.createdAt,
            updatedAt: comment.updatedAt,
          };
        }
      } else if (event.entityType === 'note') {
        const note = noteMap.get(event.entityId);
        if (note) {
          baseEvent.note = {
            id: note.id,
            entityType: note.entityType,
            entityId: note.entityId,
            author: actorMap.get(event.actorId)!,
            body: note.body,
            createdAt: note.createdAt,
            updatedAt: note.updatedAt,
          };
        }
      } else if (event.entityType === 'file') {
        const file = fileMap.get(event.entityId);
        if (file) {
          baseEvent.file = {
            id: file.id,
            uploader: actorMap.get(event.actorId)!,
            originalName: file.originalName || 'unnamed',
            url: file.url,
            key: file.key,
            bucket: file.bucket,
            sizeBytes: file.sizeBytes,
            mimeType: file.mimeType,
            metadata: file.metadata || undefined,
            source: file.source || 'other',
            createdAt: file.createdAt,
            updatedAt: file.updatedAt,
          };
        }
      } else if (event.entityType === 'task') {
        const task = taskMap.get(event.entityId);
        if (task) {
          const status = task.statusId ? taskStatusMap.get(task.statusId) : null;

          // Get assignees for this task
          const taskAssignees = (task.assignees || [])
            .map((assigneeId) => assigneeMap.get(assigneeId))
            .filter((assignee) => assignee !== undefined);

          baseEvent.task = {
            id: task.id,
            taskIdentifier: task.taskIdentifier,
            name: task.name,
            priority: task.priority,
            status: status
              ? {
                  id: status.id,
                  name: status.name,
                  color: status.color,
                }
              : null,
            creator: actorMap.get(event.actorId)!,
            assignees: taskAssignees,
            createdAt: task.createdAt,
          };
        }
      }

      return baseEvent;
    });
  }
}
