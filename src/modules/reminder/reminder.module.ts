import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/db';
import { ReminderService } from './reminder.service';
import { ReminderController } from './reminder.controller';
import { IntegrationModule } from '../integration/integration.module';

/**
 * Reminder Module
 * Provides services and controllers for managing reminders
 */
@Module({
  imports: [DatabaseModule, IntegrationModule],
  controllers: [ReminderController],
  providers: [ReminderService],
  exports: [ReminderService],
})
export class ReminderModule {}
