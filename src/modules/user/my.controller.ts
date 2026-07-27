import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { UserService } from './user.service';
import { CurrentTenant, CurrentUser, GuestReadable, GuestProjectIds } from '../../common/decorators';
import { type JwtPayload } from '../../common/decorators';
import { ProjectService } from '../project/project.service';
import { TaskService } from '../task/task.service';
import { ProjectResponseDto } from '../project/dto/project.dto';
import { TaskResponseDto } from '../task/dto/task.dto';

/**
 * My Controller
 * Handles HTTP requests for user-specific data (/my/* routes)
 */
@ApiTags('My')
@ApiBearerAuth()
@Controller('my')
export class MyController {
  constructor(
    private readonly userService: UserService,
    private readonly projectService: ProjectService,
    private readonly taskService: TaskService,
  ) {}

  /**
   * Get projects assigned to current user
   */
  @Get('projects')
  @ApiOperation({
    summary: 'Get my projects',
    description:
      'Get all projects where the current user is lead or assignee. Optionally paginated using query parameters.',
  })
  @ApiQuery({ name: 'search', required: false, type: String, description: 'Search projects by name or identifier' })
  @ApiQuery({ name: 'statusId', required: false, type: String, description: 'Filter projects by status UUID' })
  @ApiQuery({
    name: 'priority',
    required: false,
    enum: ['low', 'medium', 'high'],
    description: 'Filter projects by priority',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (1-based)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Number of items per page (max: 100)' })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    type: String,
    description: 'Field to sort paginated results by (name, identifier, updatedAt, createdAt; default: createdAt)',
  })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'], description: 'Sort order (default: desc)' })
  @ApiResponse({
    status: 200,
    description: 'Projects retrieved successfully',
    type: [ProjectResponseDto],
  })
  @GuestReadable({ scope: 'self' })
  async getMyProjects(
    @CurrentUser() currentUser: JwtPayload,
    @CurrentTenant() tenantId: string,
    @GuestProjectIds() guestProjectIds?: string[],
    @Query('search') search?: string,
    @Query('statusId') statusId?: string,
    @Query('priority') priority?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
  ): Promise<ProjectResponseDto[]> {
    const projects = await this.userService.getMyProjects(currentUser.id, tenantId, {
      search,
      statusId,
      priority,
      page,
      limit,
      sortBy,
      sortOrder,
    });
    // Defense in depth: a guest could be an assignee/lead on a project outside their
    // grant set; never surface it through /my even so.
    const scoped = guestProjectIds ? projects.filter((p) => guestProjectIds.includes(p.id)) : projects;
    return Promise.all(scoped.map((project) => this.projectService['transformToResponseDto'](project)));
  }

  /**
   * Get tasks assigned to current user
   */
  @Get('tasks')
  @ApiOperation({
    summary: 'Get my tasks',
    description: 'Get all tasks where the current user is an assignee. Optionally paginated using query parameters.',
  })
  @ApiQuery({ name: 'projectId', required: false, description: 'Filter tasks by project UUID' })
  @ApiQuery({ name: 'search', required: false, type: String, description: 'Search tasks by name or task identifier' })
  @ApiQuery({ name: 'statusId', required: false, type: String, description: 'Filter tasks by status UUID' })
  @ApiQuery({
    name: 'priority',
    required: false,
    enum: ['low', 'medium', 'high'],
    description: 'Filter tasks by priority',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (1-based)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Number of items per page (max: 100)' })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    type: String,
    description:
      'Field to sort paginated results by (name, taskIdentifier, updatedAt, priority, createdAt; default: createdAt)',
  })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'], description: 'Sort order (default: desc)' })
  @ApiResponse({
    status: 200,
    description: 'Tasks retrieved successfully',
    type: [TaskResponseDto],
  })
  @GuestReadable({ scope: 'self' })
  async getMyTasks(
    @CurrentUser() currentUser: JwtPayload,
    @CurrentTenant() tenantId: string,
    @GuestProjectIds() guestProjectIds?: string[],
    @Query('projectId') projectId?: string,
    @Query('search') search?: string,
    @Query('statusId') statusId?: string,
    @Query('priority') priority?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
  ): Promise<TaskResponseDto[]> {
    const tasks = await this.userService.getMyTasks(currentUser.id, tenantId, projectId, {
      search,
      statusId,
      priority,
      page,
      limit,
      sortBy,
      sortOrder,
    });
    // Defense in depth: never surface a task from a project outside the guest's grant set.
    const scoped = guestProjectIds ? tasks.filter((t) => guestProjectIds.includes(t.projectId)) : tasks;
    return Promise.all(scoped.map((task) => this.taskService['transformToResponseDto'](task)));
  }
}
