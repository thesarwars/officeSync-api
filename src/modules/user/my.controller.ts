import { Controller, Get } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { UserService } from './user.service';
import { CurrentTenant, CurrentUser } from '../../common/decorators';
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
    description: 'Get all projects where the current user is lead or assignee',
  })
  @ApiResponse({
    status: 200,
    description: 'Projects retrieved successfully',
    type: [ProjectResponseDto],
  })
  async getMyProjects(
    @CurrentUser() currentUser: JwtPayload,
    @CurrentTenant() tenantId: string,
  ): Promise<ProjectResponseDto[]> {
    const projects = await this.userService.getMyProjects(currentUser.id, tenantId);
    return Promise.all(projects.map((project) => this.projectService['transformToResponseDto'](project)));
  }

  /**
   * Get tasks assigned to current user
   */
  @Get('tasks')
  @ApiOperation({
    summary: 'Get my tasks',
    description: 'Get all tasks where the current user is an assignee',
  })
  @ApiResponse({
    status: 200,
    description: 'Tasks retrieved successfully',
    type: [TaskResponseDto],
  })
  async getMyTasks(
    @CurrentUser() currentUser: JwtPayload,
    @CurrentTenant() tenantId: string,
  ): Promise<TaskResponseDto[]> {
    const tasks = await this.userService.getMyTasks(currentUser.id, tenantId);
    return Promise.all(tasks.map((task) => this.taskService['transformToResponseDto'](task)));
  }
}
