import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Inject, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { activities } from '../../content/schema/content.schema';
import { QUEUE_NAMES, ACTIVITY_JOB_TYPES } from '../../../core/queue/queues';

/**
 * Activity job data interface
 */
interface ActivityJobData {
  tenantId: string;
  actorId: string;
  entityType: 'project' | 'task' | 'note';
  entityId: string;
  action: string;
  payload?: Record<string, any> | null;
}

/**
 * Batch activity job data interface
 */
interface BatchActivityJobData {
  activities: ActivityJobData[];
}

/**
 * Activity Logger Processor
 * Handles asynchronous activity logging via BullMQ
 */
@Injectable()
@Processor(QUEUE_NAMES.ACTIVITY_LOGGER, {
  concurrency: 5,
  limiter: {
    max: 100,
    duration: 1000,
  },
})
export class ActivityLoggerProcessor extends WorkerHost {
  private readonly logger = new Logger(ActivityLoggerProcessor.name);

  constructor(@Inject(DRIZZLE_CLIENT) private readonly db: Database) {
    super();
  }

  /**
   * Process activity logging jobs
   */
  async process(job: Job<ActivityJobData | BatchActivityJobData>): Promise<void> {
    const { name, data } = job;

    try {
      switch (name) {
        case ACTIVITY_JOB_TYPES.LOG_ACTIVITY:
          await this.logSingleActivity(data as ActivityJobData);
          break;

        case ACTIVITY_JOB_TYPES.LOG_BATCH:
          await this.logBatchActivities((data as BatchActivityJobData).activities);
          break;

        default:
          this.logger.warn(`Unknown job type: ${name}`);
      }
    } catch (error) {
      this.logger.error(`Failed to process activity job ${job.id}: ${error.message}`, error.stack);
      throw error; // Re-throw to trigger retry
    }
  }

  /**
   * Log a single activity
   */
  private async logSingleActivity(data: ActivityJobData): Promise<void> {
    this.logger.log(`Processing activity: ${data.action} on ${data.entityType} ${data.entityId}`);

    await this.db.insert(activities).values({
      tenantId: data.tenantId,
      actorId: data.actorId,
      entityType: data.entityType,
      entityId: data.entityId,
      action: data.action,
      payload: data.payload,
    });

    this.logger.log(`Activity logged: ${data.action} on ${data.entityType} ${data.entityId}`);
  }

  /**
   * Log multiple activities in batch
   */
  private async logBatchActivities(activitiesData: ActivityJobData[]): Promise<void> {
    if (activitiesData.length === 0) {
      return;
    }

    this.logger.log(`Processing batch of ${activitiesData.length} activities`);

    const values = activitiesData.map((data) => ({
      tenantId: data.tenantId,
      actorId: data.actorId,
      entityType: data.entityType,
      entityId: data.entityId,
      action: data.action,
      payload: data.payload,
    }));

    await this.db.insert(activities).values(values);

    this.logger.log(`Batch of ${activitiesData.length} activities logged successfully`);
  }
}
