import { Module, forwardRef } from '@nestjs/common';
import { TaskController } from './task.controller';
import { TaskService } from './task.service';
import { TaskLabelToggleService } from './services/task-label-toggle.service';
import { DatabaseModule } from '../../core/db';
import { ProjectModule } from '../project/project.module';
import { EmailModule } from '../email/email.module';
import { FileModule } from '../file/file.module';
import { NotificationModule } from '../notification/notification.module';
import { ContentService } from '../content/content.service';
import { SettingsService } from '../settings/settings.service';
import { ActivityModule } from '../activity/activity.module';
import { GanttService } from '../gantt/gantt.service';
import { WebSocketModule } from '../websocket/websocket.module';

/**
 * Task Module
 * Handles task management, sub-tasks, and message linking
 * Depends on ProjectModule for task identifier generation
 */
@Module({
  imports: [
    DatabaseModule,
    ProjectModule,
    EmailModule,
    FileModule,
    ActivityModule,
    NotificationModule,
    forwardRef(() => WebSocketModule),
  ],
  controllers: [TaskController],
  providers: [TaskService, TaskLabelToggleService, ContentService, SettingsService, GanttService],
  exports: [TaskService],
})
export class TaskModule {}
