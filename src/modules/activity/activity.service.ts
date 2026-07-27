import { Injectable, Inject, Logger } from '@nestjs/common';
import { eq, and, isNull, desc, inArray, gte, lte, sql } from 'drizzle-orm';
import { Queue } from 'bullmq';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { activities, Activity } from '../content/schema/content.schema';
import {
  CreateActivityDto,
  ActivityResponseDto,
  ActivityUserDto,
  ActivityFilterDto,
  ActivityPageResponseDto,
  PaginationMetaDto,
} from './dto/activity.dto';
import { users } from '../user/schema/user.schema';
import { ACTIVITY_LOGGER_QUEUE } from '../../core/queue/queue.module';
import { ACTIVITY_JOB_TYPES } from '../../core/queue/queues';
import { buildActivityData } from './activity.helper';
import { EntitlementsService } from '../billing/entitlements.service';

/**
 * Activity Service
 * Handles activity logging for projects and tasks
 * Supports both synchronous and asynchronous logging
 */
@Injectable()
export class ActivityService {
  private readonly logger = new Logger(ActivityService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    @Inject(ACTIVITY_LOGGER_QUEUE) private readonly activityQueue: Queue,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * Log activity synchronously (for critical operations)
   * Use for: create, delete operations
   */
  async logSync(
    tenantId: string,
    actorId: string,
    entityType: 'project' | 'task' | 'note',
    entityId: string,
    action: string,
    payload?: Record<string, any>,
  ): Promise<void> {
    try {
      const activityData = buildActivityData(tenantId, actorId, entityType, entityId, action, payload);

      await this.db.insert(activities).values(activityData);

      this.logger.log(`Activity logged (sync): ${action} on ${entityType} ${entityId}`);
    } catch (error) {
      // Don't throw - activity logging should never break main operations
      this.logger.error(`Failed to log activity (sync): ${error.message}`, error.stack);
    }
  }

  /**
   * Log activity asynchronously via BullMQ (for non-critical operations)
   * Use for: updates, comments, notes, files, links
   */
  async logAsync(
    tenantId: string,
    actorId: string,
    entityType: 'project' | 'task' | 'note',
    entityId: string,
    action: string,
    payload?: Record<string, any>,
  ): Promise<void> {
    try {
      const activityData = buildActivityData(tenantId, actorId, entityType, entityId, action, payload);

      await this.activityQueue.add(ACTIVITY_JOB_TYPES.LOG_ACTIVITY, activityData);

      this.logger.log(`Activity queued (async): ${action} on ${entityType} ${entityId}`);
    } catch (error) {
      // Fallback to sync if queue fails
      this.logger.warn(`Failed to queue activity, falling back to sync: ${error.message}`);
      await this.logSync(tenantId, actorId, entityType, entityId, action, payload);
    }
  }

  /**
   * Log multiple activities in batch (async)
   */
  async logBatch(
    activitiesData: Array<{
      tenantId: string;
      actorId: string;
      entityType: 'project' | 'task' | 'note';
      entityId: string;
      action: string;
      payload?: Record<string, any>;
    }>,
  ): Promise<void> {
    try {
      const activities = activitiesData.map((data) =>
        buildActivityData(data.tenantId, data.actorId, data.entityType, data.entityId, data.action, data.payload),
      );

      await this.activityQueue.add(ACTIVITY_JOB_TYPES.LOG_BATCH, { activities });

      this.logger.log(`Batch of ${activities.length} activities queued`);
    } catch (error) {
      this.logger.error(`Failed to queue batch activities: ${error.message}`, error.stack);
    }
  }

  /**
   * Get activities for an entity with filters and pagination
   * Optimized for hundreds/thousands of logs
   */
  async findByEntity(
    tenantId: string,
    entityType: 'project' | 'task' | 'note',
    entityId: string,
    filters: ActivityFilterDto = {},
    /**
     * When set (guest requests), the feed is hard-limited to these action types
     * regardless of the caller's filter — the "non-sensitive activities" carve-out.
     */
    allowedActions?: string[],
  ): Promise<ActivityPageResponseDto> {
    const { page = 1, limit = 50, actionTypes, actorId, fromDate, toDate } = filters;

    // Build where conditions
    const conditions = [
      eq(activities.tenantId, tenantId),
      eq(activities.entityType, entityType),
      eq(activities.entityId, entityId),
      isNull(activities.deletedAt),
    ];

    // History window (EPIC-03): hide activity older than the plan's cutoff.
    const cutoff = await this.entitlements.getHistoryCutoff(tenantId);
    if (cutoff) {
      conditions.push(gte(activities.createdAt, cutoff));
    }

    // Hard cap the visible action set (guest carve-out), intersected with any caller filter.
    const effectiveActions =
      allowedActions && actionTypes && actionTypes.length > 0
        ? actionTypes.filter((a) => allowedActions.includes(a))
        : (allowedActions ?? actionTypes);

    if (effectiveActions && effectiveActions.length > 0) {
      conditions.push(inArray(activities.action, effectiveActions));
    } else if (allowedActions && allowedActions.length === 0) {
      // A guest with an empty allowlist sees nothing — never fall through to unfiltered.
      conditions.push(inArray(activities.action, ['__none__']));
    }

    if (actorId) {
      conditions.push(eq(activities.actorId, actorId));
    }

    if (fromDate) {
      conditions.push(gte(activities.createdAt, new Date(fromDate)));
    }

    if (toDate) {
      conditions.push(lte(activities.createdAt, new Date(toDate)));
    }

    // Get total count for pagination
    const [countResult] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(activities)
      .where(and(...conditions));

    const total = countResult?.count || 0;

    if (total === 0) {
      return {
        data: [],
        meta: {
          page,
          limit,
          total: 0,
          totalPages: 0,
          hasNext: false,
          hasPrev: false,
        },
      };
    }

    // Fetch paginated activities
    const offset = (page - 1) * limit;
    const allActivities = await this.db
      .select()
      .from(activities)
      .where(and(...conditions))
      .orderBy(desc(activities.createdAt))
      .limit(limit)
      .offset(offset);

    // Batch fetch actors
    const actorIds = [...new Set(allActivities.map((a) => a.actorId))];
    const actorsData = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(inArray(users.id, actorIds), isNull(users.deletedAt)));

    const actorMap = new Map(actorsData.map((u) => [u.id, u]));

    // Transform to response DTOs
    const data = allActivities.map((activity) => ({
      id: activity.id,
      entityType: activity.entityType,
      entityId: activity.entityId,
      action: activity.action,
      actor: actorMap.get(activity.actorId)!,
      payload: activity.payload,
      createdAt: activity.createdAt,
    }));

    // Calculate pagination metadata
    const totalPages = Math.ceil(total / limit);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
    };
  }
}
