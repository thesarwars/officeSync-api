import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/db';
import { ReminderService } from './reminder.service';

/**
 * Reminder Module
 * Provides services for managing reminders
 */
@Module({
  imports: [DatabaseModule],
  providers: [ReminderService],
  exports: [ReminderService],
})
export class ReminderModule {}
