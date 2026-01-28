import { Injectable, Inject, Logger } from '@nestjs/common';
import { eq, and, isNull, or, ilike, sql } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { projects } from '../project/schema/project.schema';
import { tasks } from '../task/schema/task.schema';
import { ProjectService } from '../project/project.service';
import { TaskService } from '../task/task.service';
import { SearchQueryDto, SearchResponseDto } from './dto/search.dto';

/**
 * Search Service
 * Handles global search across projects and tasks
 */
@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly projectService: ProjectService,
    private readonly taskService: TaskService,
  ) {}

  /**
   * Search projects and tasks by query string
   * Searches in name and identifier fields
   * Returns paginated results with total counts (or all results if pagination not specified)
   */
  async search(tenantId: string, searchDto: SearchQueryDto): Promise<SearchResponseDto> {
    const { query, page, limit } = searchDto;

    this.logger.log(`Searching for: "${query}" in tenant: ${tenantId}`);

    // Build search pattern for ILIKE (case-insensitive)
    const searchPattern = `%${query}%`;

    // Search projects - get IDs first for counting
    const projectConditions = and(
      eq(projects.tenantId, tenantId),
      isNull(projects.deletedAt),
      or(ilike(projects.name, searchPattern), ilike(projects.identifier, searchPattern)),
    );

    // Get total project count
    const [projectCountResult] = await this.db
      .select({ count: sql<number>`cast(count(*) as integer)` })
      .from(projects)
      .where(projectConditions);
    const totalProjectsCount = projectCountResult?.count || 0;

    // Get project IDs (with optional pagination)
    const projectResults =
      limit !== undefined && page !== undefined
        ? await this.db
            .select({ id: projects.id })
            .from(projects)
            .where(projectConditions)
            .limit(limit)
            .offset((page - 1) * limit)
        : await this.db.select({ id: projects.id }).from(projects).where(projectConditions);

    // Fetch full project details using ProjectService
    const projectIds = projectResults.map((p) => p.id);
    const projectsData =
      projectIds.length > 0 ? await Promise.all(projectIds.map((id) => this.projectService.findOne(tenantId, id))) : [];

    // Search tasks - get IDs first for counting
    const taskConditions = and(
      eq(tasks.tenantId, tenantId),
      isNull(tasks.deletedAt),
      or(ilike(tasks.name, searchPattern), ilike(tasks.taskIdentifier, searchPattern)),
    );

    // Get total task count
    const [taskCountResult] = await this.db
      .select({ count: sql<number>`cast(count(*) as integer)` })
      .from(tasks)
      .where(taskConditions);
    const totalTasksCount = taskCountResult?.count || 0;

    // Get task IDs (with optional pagination)
    const taskResults =
      limit !== undefined && page !== undefined
        ? await this.db
            .select({ id: tasks.id })
            .from(tasks)
            .where(taskConditions)
            .limit(limit)
            .offset((page - 1) * limit)
        : await this.db.select({ id: tasks.id }).from(tasks).where(taskConditions);

    // Fetch full task details using TaskService
    const taskIds = taskResults.map((t) => t.id);
    const tasksData =
      taskIds.length > 0 ? await Promise.all(taskIds.map((id) => this.taskService.findOne(tenantId, id))) : [];

    this.logger.log(
      `Search results - Projects: ${totalProjectsCount} (showing ${projectsData.length}), Tasks: ${totalTasksCount} (showing ${tasksData.length})`,
    );

    return {
      totalProjectsCount,
      totalTasksCount,
      projects: projectsData,
      tasks: tasksData,
      page,
      limit,
    };
  }
}
