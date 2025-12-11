import { Module } from '@nestjs/common';
import { ProjectController } from './project.controller';
import { ProjectService } from './project.service';
import { DatabaseModule } from '../../core/db';
import { ContentService } from '../content/content.service';
import { GanttService } from '../gantt/gantt.service';
import { SettingsService } from '../settings/settings.service';

/**
 * Project Module
 * Handles project management and email linking
 */
@Module({
  imports: [DatabaseModule],
  controllers: [ProjectController],
  providers: [ProjectService, ContentService, GanttService, SettingsService],
  exports: [ProjectService],
})
export class ProjectModule {}
