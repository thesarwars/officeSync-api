import { Module, forwardRef } from '@nestjs/common';
import { ProjectController } from './project.controller';
import { ProjectService } from './project.service';
import { ProjectLabelToggleService } from './services/project-label-toggle.service';
import { TimelineService } from './timeline.service';
import { TimelineLoggerService } from './timeline-logger.service';
import { DatabaseModule } from '../../core/db';
import { ContentService } from '../content/content.service';
import { GanttService } from '../gantt/gantt.service';
import { SettingsService } from '../settings/settings.service';
import { EmailModule } from '../email/email.module';
import { FileModule } from '../file/file.module';
import { ActivityModule } from '../activity/activity.module';
import { NotificationModule } from '../notification/notification.module';
import { WebSocketModule } from '../websocket/websocket.module';

/**
 * Project Module
 * Handles project management and email linking
 */
@Module({
  imports: [
    DatabaseModule,
    EmailModule,
    FileModule,
    ActivityModule,
    NotificationModule,
    forwardRef(() => WebSocketModule),
  ],
  controllers: [ProjectController],
  providers: [
    ProjectService,
    ProjectLabelToggleService,
    TimelineService,
    TimelineLoggerService,
    ContentService,
    GanttService,
    SettingsService,
  ],
  exports: [ProjectService, TimelineLoggerService],
})
export class ProjectModule {}
