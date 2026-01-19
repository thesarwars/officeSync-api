import { Module } from '@nestjs/common';
import { TaskController } from './task.controller';
import { TaskService } from './task.service';
import { DatabaseModule } from '../../core/db';
import { ProjectModule } from '../project/project.module';
import { EmailModule } from '../email/email.module';
import { FileModule } from '../file/file.module';
import { ContentService } from '../content/content.service';
import { SettingsService } from '../settings/settings.service';
import { ActivityModule } from '../activity/activity.module';

/**
 * Task Module
 * Handles task management, sub-tasks, and message linking
 * Depends on ProjectModule for task identifier generation
 */
@Module({
  imports: [DatabaseModule, ProjectModule, EmailModule, FileModule, ActivityModule],
  controllers: [TaskController],
  providers: [TaskService, ContentService, SettingsService],
  exports: [TaskService],
})
export class TaskModule {}
