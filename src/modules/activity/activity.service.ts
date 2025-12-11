import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { eq, and, isNull, desc } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { activities, Activity } from '../content/schema/content.schema';
import { CreateActivityDto } from './dto/activity.dto';

/**
 * Activity Service
 * Handles activity logging for projects and tasks
 * Activities are append-only logs
 */
@Injectable()
export class ActivityService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Log an activity (create)
   */
  async log(tenantId: string, actorId: string, createDto: CreateActivityDto): Promise<Activity> {
    this.logger.log(`Logging activity: ${createDto.action} on ${createDto.entityType} ${createDto.entityId}`);

    const [activity] = await this.db
      .insert(activities)
      .values({
        tenantId,
        actorId,
        ...createDto,
      })
      .returning();

    this.logger.log(`Activity logged successfully: ${activity.id}`);
    return activity;
  }

  /**
   * Get all activities for an entity (project or task)
   */
  async findByEntity(tenantId: string, entityType: 'project' | 'task' | 'note', entityId: string): Promise<Activity[]> {
    this.logger.log(`Finding activities for ${entityType}: ${entityId} in tenant: ${tenantId}`);

    return this.db
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.tenantId, tenantId),
          eq(activities.entityType, entityType),
          eq(activities.entityId, entityId),
          isNull(activities.deletedAt),
        ),
      )
      .orderBy(desc(activities.createdAt));
  }

  /**
   * Get a single activity by ID
   */
  async findOne(tenantId: string, activityId: string): Promise<Activity> {
    this.logger.log(`Finding activity: ${activityId} for tenant: ${tenantId}`);

    const [activity] = await this.db
      .select()
      .from(activities)
      .where(and(eq(activities.id, activityId), eq(activities.tenantId, tenantId), isNull(activities.deletedAt)))
      .limit(1);

    if (!activity) {
      throw new NotFoundException(`Activity not found`);
    }

    return activity;
  }
}
