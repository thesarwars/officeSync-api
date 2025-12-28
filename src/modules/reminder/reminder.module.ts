import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/db';
import { ReminderService } from './reminder.service';
import { IntegrationModule } from '../integration/integration.module';

/**
 * Reminder Module
 * Provides services for managing reminders
 */
@Module({
  imports: [DatabaseModule, IntegrationModule],
  providers: [ReminderService],
  exports: [ReminderService],
})
export class ReminderModule {}
