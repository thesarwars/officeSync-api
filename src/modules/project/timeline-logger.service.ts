import { Injectable, Inject } from '@nestjs/common';
import { eq, and } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { projectTimelines } from './schema/project-timeline.schema';

/**
 * Timeline Logger Service
 * Centralized service for logging timeline events to project_timelines table
 * 
 * Usage:
 * - Call logEvent() after creating any timeline-worthy entity
 * - Call deleteEvent() when soft-deleting source entities
 * - Ensures consistent timeline population across all services
 */
@Injectable()
export class TimelineLoggerService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Log a timeline event
   * Should be called immediately after creating a timeline-worthy entity
   */
  async logEvent(data: {
    tenantId: string;
    projectId: string;
    eventType: 'project.update' | 'project.comment' | 'project.note' | 'project.file' | 'project.task.created';
    entityType: 'project_update' | 'comment' | 'note' | 'file' | 'task';
    entityId: string;
    actorId: string;
    eventTimestamp?: Date;
  }): Promise<void> {
    try {
      await this.db.insert(projectTimelines).values({
        tenantId: data.tenantId,
        projectId: data.projectId,
        eventType: data.eventType,
        entityType: data.entityType,
        entityId: data.entityId,
        actorId: data.actorId,
        eventTimestamp: data.eventTimestamp || new Date(),
      });

      this.logger.log(`Timeline event logged: ${data.eventType} for ${data.entityType}:${data.entityId}`);
    } catch (error) {
      // Log error but don't fail the parent operation
      this.logger.error('Failed to log timeline event', {
        error: error.message,
        data,
      });
    }
  }

  /**
   * Soft delete a timeline event
   * Call this when the source entity is soft-deleted
   */
  async deleteEvent(entityType: string, entityId: string): Promise<void> {
    try {
      await this.db
        .update(projectTimelines)
        .set({ deletedAt: new Date() })
        .where(and(eq(projectTimelines.entityType, entityType), eq(projectTimelines.entityId, entityId)));

      this.logger.log(`Timeline event deleted for ${entityType}:${entityId}`);
    } catch (error) {
      this.logger.error('Failed to delete timeline event', {
        error: error.message,
        entityType,
        entityId,
      });
    }
  }

  /**
   * Restore a soft-deleted timeline event
   * Call this if the source entity is restored
   */
  async restoreEvent(entityType: string, entityId: string): Promise<void> {
    try {
      await this.db
        .update(projectTimelines)
        .set({ deletedAt: null })
        .where(and(eq(projectTimelines.entityType, entityType), eq(projectTimelines.entityId, entityId)));

      this.logger.log(`Timeline event restored for ${entityType}:${entityId}`);
    } catch (error) {
      this.logger.error('Failed to restore timeline event', {
        error: error.message,
        entityType,
        entityId,
      });
    }
  }
}
