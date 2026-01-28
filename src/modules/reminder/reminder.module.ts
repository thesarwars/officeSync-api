import { Module, forwardRef } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { DatabaseModule } from '../../core/db';
import { ReminderService } from './reminder.service';
import { ReminderController } from './reminder.controller';
import { ReminderProcessor } from './jobs/reminder.processor';
import { IntegrationModule } from '../integration/integration.module';
import { NotificationModule } from '../notification/notification.module';
import { WebSocketModule } from '../websocket/websocket.module';
import { QUEUE_NAMES } from '../../core/queue/queues';

/**
 * Reminder Module
 * Provides services and controllers for managing reminders
 */
@Module({
  imports: [
    DatabaseModule,
    IntegrationModule,
    forwardRef(() => NotificationModule),
    forwardRef(() => WebSocketModule),
    BullModule.registerQueue({
      name: QUEUE_NAMES.REMINDERS,
    }),
  ],
  controllers: [ReminderController],
  providers: [ReminderService, ReminderProcessor],
  exports: [ReminderService],
})
export class ReminderModule {}
