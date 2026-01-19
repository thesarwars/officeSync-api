import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ActivityController } from './activity.controller';
import { ActivityService } from './activity.service';
import { ActivityLoggerProcessor } from './jobs/activity-logger.processor';
import { DatabaseModule } from '../../core/db';
import { QueueModule } from '../../core/queue/queue.module';
import { QUEUE_NAMES } from '../../core/queue/queues';

/**
 * Activity Module
 * Handles activity logging for projects and tasks
 * Supports both synchronous and asynchronous logging via BullMQ
 */
@Module({
  imports: [
    DatabaseModule,
    QueueModule,
    BullModule.registerQueue({
      name: QUEUE_NAMES.ACTIVITY_LOGGER,
    }),
  ],
  controllers: [ActivityController],
  providers: [ActivityService, ActivityLoggerProcessor],
  exports: [ActivityService],
})
export class ActivityModule {}
