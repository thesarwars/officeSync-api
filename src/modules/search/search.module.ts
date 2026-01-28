import { Module } from '@nestjs/common';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import { DatabaseModule } from '../../core/db';
import { ProjectModule } from '../project/project.module';
import { TaskModule } from '../task/task.module';

/**
 * Search Module
 * Provides global search functionality across projects and tasks
 */
@Module({
  imports: [DatabaseModule, ProjectModule, TaskModule],
  controllers: [SearchController],
  providers: [SearchService],
  exports: [SearchService],
})
export class SearchModule {}
