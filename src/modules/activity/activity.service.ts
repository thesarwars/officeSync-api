import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { eq, and, isNull, desc, inArray } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { activities, Activity } from '../content/schema/content.schema';
import { CreateActivityDto, ActivityResponseDto, ActivityUserDto } from './dto/activity.dto';
import { users } from '../user/schema/user.schema';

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
  async log(tenantId: string, actorId: string, createDto: CreateActivityDto): Promise<ActivityResponseDto> {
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
    return this.transformToResponseDto(activity);
  }

  /**
   * Get all activities for an entity (project or task)
   * Optimized: Batch fetches all actors in a single query
   */
  async findByEntity(
    tenantId: string,
    entityType: 'project' | 'task' | 'note',
    entityId: string,
  ): Promise<ActivityResponseDto[]> {
    this.logger.log(`Finding activities for ${entityType}: ${entityId} in tenant: ${tenantId}`);

    const allActivities = await this.db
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

    if (allActivities.length === 0) {
      return [];
    }

    // Collect all unique actor IDs
    const actorIds = [...new Set(allActivities.map((a) => a.actorId))];

    // Batch fetch all actors once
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

    // Transform activities with cached actor data
    return allActivities.map((activity) => ({
      id: activity.id,
      entityType: activity.entityType,
      entityId: activity.entityId,
      action: activity.action,
      actor: actorMap.get(activity.actorId)!,
      payload: activity.payload,
      createdAt: activity.createdAt,
    }));
  }

  /**
   * Get a single activity by ID
   */
  async findOne(tenantId: string, activityId: string): Promise<ActivityResponseDto> {
    this.logger.log(`Finding activity: ${activityId} for tenant: ${tenantId}`);

    const [activity] = await this.db
      .select()
      .from(activities)
      .where(and(eq(activities.id, activityId), eq(activities.tenantId, tenantId), isNull(activities.deletedAt)))
      .limit(1);

    if (!activity) {
      throw new NotFoundException(`Activity not found`);
    }

    return this.transformToResponseDto(activity);
  }

  /**
   * Transform activity to DTO with related objects
   */
  private async transformToResponseDto(activity: Activity): Promise<ActivityResponseDto> {
    // Fetch actor
    const [actorData] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(eq(users.id, activity.actorId), isNull(users.deletedAt)))
      .limit(1);

    if (!actorData) {
      throw new NotFoundException('Activity actor not found');
    }

    return {
      id: activity.id,
      entityType: activity.entityType,
      entityId: activity.entityId,
      action: activity.action,
      actor: actorData,
      payload: activity.payload,
      createdAt: activity.createdAt,
    };
  }
}
