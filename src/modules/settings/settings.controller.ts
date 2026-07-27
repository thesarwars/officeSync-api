import { Controller, Get, Post, Patch, Delete, Body, Param, HttpCode, HttpStatus, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { SettingsService } from './settings.service';
import { GuestReadable } from '../../common/decorators';
import { CurrentUser, CurrentTenant } from '../../common/decorators';
import type { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import {
  UpdateProfileSettingsDto,
  ProfileSettingsResponseDto,
  UpdateNotificationSettingsDto,
  NotificationSettingsResponseDto,
  UpdateGeneralSettingsDto,
  GeneralSettingsResponseDto,
  CreateProjectLabelDto,
  UpdateProjectLabelDto,
  ProjectLabelResponseDto,
  CreateTaskLabelDto,
  UpdateTaskLabelDto,
  TaskLabelResponseDto,
  CreateProjectStatusDto,
  UpdateProjectStatusDto,
  ProjectStatusResponseDto,
  CreateTaskStatusDto,
  UpdateTaskStatusDto,
  TaskStatusResponseDto,
  CreateProjectUpdateTypeDto,
  UpdateProjectUpdateTypeDto,
  ProjectUpdateTypeResponseDto,
} from './dto/settings.dto';

/**
 * Settings Controller
 * Handles all settings-related operations for the authenticated user and tenant
 */
@ApiTags('Settings')
@ApiBearerAuth()
@Controller('settings')
export class SettingsController {
  constructor(private readonly service: SettingsService) {}

  /**
   * ==========================================
   * Profile Settings
   * ==========================================
   */
  @Get('profile')
  @ApiOperation({ summary: 'Get profile settings' })
  @ApiResponse({ status: 200, description: 'Profile settings retrieved', type: ProfileSettingsResponseDto })
  async getProfileSettings(@CurrentUser() user: JwtPayload): Promise<ProfileSettingsResponseDto> {
    return this.service.getProfileSettings(user.id);
  }

  @Patch('profile')
  @ApiOperation({ summary: 'Update profile settings' })
  @ApiResponse({ status: 200, description: 'Profile settings updated', type: ProfileSettingsResponseDto })
  async updateProfileSettings(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateProfileSettingsDto,
  ): Promise<ProfileSettingsResponseDto> {
    return this.service.updateProfileSettings(user.id, user.tenantId, dto);
  }

  /**
   * ==========================================
   * Notification Settings
   * ==========================================
   */
  @Get('notifications')
  @ApiOperation({ summary: 'Get notification settings' })
  @ApiResponse({
    status: 200,
    description: 'Notification settings retrieved',
    type: NotificationSettingsResponseDto,
  })
  async getNotificationSettings(@CurrentUser() user: JwtPayload): Promise<NotificationSettingsResponseDto> {
    return this.service.getNotificationSettings(user.id);
  }

  @Patch('notifications')
  @ApiOperation({ summary: 'Update notification settings' })
  @ApiResponse({
    status: 200,
    description: 'Notification settings updated',
    type: NotificationSettingsResponseDto,
  })
  async updateNotificationSettings(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateNotificationSettingsDto,
  ): Promise<NotificationSettingsResponseDto> {
    return this.service.updateNotificationSettings(user.id, dto);
  }

  /**
   * ==========================================
   * General Settings
   * ==========================================
   */
  @Get('general')
  @ApiOperation({ summary: 'Get general settings' })
  @ApiResponse({ status: 200, description: 'General settings retrieved', type: GeneralSettingsResponseDto })
  async getGeneralSettings(@CurrentTenant() tenantId: string): Promise<GeneralSettingsResponseDto> {
    return this.service.getGeneralSettings(tenantId);
  }

  @Patch('general')
  @ApiOperation({ summary: 'Update general settings' })
  @ApiResponse({ status: 200, description: 'General settings updated', type: GeneralSettingsResponseDto })
  async updateGeneralSettings(
    @CurrentTenant() tenantId: string,
    @Body() dto: UpdateGeneralSettingsDto,
  ): Promise<GeneralSettingsResponseDto> {
    return this.service.updateGeneralSettings(tenantId, dto);
  }

  /**
   * ==========================================
   * Project Labels
   * ==========================================
   */
  @Get('projects/labels')
  @ApiOperation({ summary: 'Get all project labels' })
  @ApiResponse({ status: 200, description: 'Project labels retrieved', type: [ProjectLabelResponseDto] })
  @GuestReadable({ scope: 'self' })
  async getProjectLabels(@CurrentTenant() tenantId: string): Promise<ProjectLabelResponseDto[]> {
    return this.service.getProjectLabels(tenantId);
  }

  @Post('projects/labels')
  @ApiOperation({ summary: 'Create a project label' })
  @ApiResponse({ status: 201, description: 'Project label created', type: ProjectLabelResponseDto })
  async createProjectLabel(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateProjectLabelDto,
  ): Promise<ProjectLabelResponseDto> {
    return this.service.createProjectLabel(tenantId, dto);
  }

  @Patch('projects/labels/:id')
  @ApiOperation({ summary: 'Update a project label' })
  @ApiParam({ name: 'id', description: 'Label UUID' })
  @ApiResponse({ status: 200, description: 'Project label updated', type: ProjectLabelResponseDto })
  @ApiResponse({ status: 404, description: 'Label not found' })
  async updateProjectLabel(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProjectLabelDto,
  ): Promise<ProjectLabelResponseDto> {
    return this.service.updateProjectLabel(tenantId, id, dto);
  }

  @Delete('projects/labels/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a project label' })
  @ApiParam({ name: 'id', description: 'Label UUID' })
  @ApiResponse({ status: 204, description: 'Project label deleted' })
  @ApiResponse({ status: 404, description: 'Label not found' })
  async deleteProjectLabel(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.service.deleteProjectLabel(tenantId, id);
  }

  /**
   * ==========================================
   * Task Labels
   * ==========================================
   */
  @Get('tasks/labels')
  @ApiOperation({ summary: 'Get all task labels' })
  @ApiResponse({ status: 200, description: 'Task labels retrieved', type: [TaskLabelResponseDto] })
  @GuestReadable({ scope: 'self' })
  async getTaskLabels(@CurrentTenant() tenantId: string): Promise<TaskLabelResponseDto[]> {
    return this.service.getTaskLabels(tenantId);
  }

  @Post('tasks/labels')
  @ApiOperation({ summary: 'Create a task label' })
  @ApiResponse({ status: 201, description: 'Task label created', type: TaskLabelResponseDto })
  async createTaskLabel(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateTaskLabelDto,
  ): Promise<TaskLabelResponseDto> {
    return this.service.createTaskLabel(tenantId, dto);
  }

  @Patch('tasks/labels/:id')
  @ApiOperation({ summary: 'Update a task label' })
  @ApiParam({ name: 'id', description: 'Label UUID' })
  @ApiResponse({ status: 200, description: 'Task label updated', type: TaskLabelResponseDto })
  @ApiResponse({ status: 404, description: 'Label not found' })
  async updateTaskLabel(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTaskLabelDto,
  ): Promise<TaskLabelResponseDto> {
    return this.service.updateTaskLabel(tenantId, id, dto);
  }

  @Delete('tasks/labels/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a task label' })
  @ApiParam({ name: 'id', description: 'Label UUID' })
  @ApiResponse({ status: 204, description: 'Task label deleted' })
  @ApiResponse({ status: 404, description: 'Label not found' })
  async deleteTaskLabel(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.service.deleteTaskLabel(tenantId, id);
  }

  /**
   * ==========================================
   * Project Statuses
   * ==========================================
   */
  @Get('projects/statuses')
  @ApiOperation({ summary: 'Get all project statuses' })
  @ApiResponse({ status: 200, description: 'Project statuses retrieved', type: [ProjectStatusResponseDto] })
  @GuestReadable({ scope: 'self' })
  async getProjectStatuses(@CurrentTenant() tenantId: string): Promise<ProjectStatusResponseDto[]> {
    return this.service.getProjectStatuses(tenantId);
  }

  @Post('projects/statuses')
  @ApiOperation({ summary: 'Create a project status' })
  @ApiResponse({ status: 201, description: 'Project status created', type: ProjectStatusResponseDto })
  async createProjectStatus(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateProjectStatusDto,
  ): Promise<ProjectStatusResponseDto> {
    return this.service.createProjectStatus(tenantId, dto);
  }

  @Patch('projects/statuses/:id')
  @ApiOperation({ summary: 'Update a project status' })
  @ApiParam({ name: 'id', description: 'Status UUID' })
  @ApiResponse({ status: 200, description: 'Project status updated', type: ProjectStatusResponseDto })
  @ApiResponse({ status: 404, description: 'Status not found' })
  async updateProjectStatus(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProjectStatusDto,
  ): Promise<ProjectStatusResponseDto> {
    return this.service.updateProjectStatus(tenantId, id, dto);
  }

  @Delete('projects/statuses/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a project status' })
  @ApiParam({ name: 'id', description: 'Status UUID' })
  @ApiResponse({ status: 204, description: 'Project status deleted' })
  @ApiResponse({ status: 404, description: 'Status not found' })
  async deleteProjectStatus(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.service.deleteProjectStatus(tenantId, id);
  }

  /**
   * ==========================================
   * Task Statuses
   * ==========================================
   */
  @Get('tasks/statuses')
  @ApiOperation({ summary: 'Get all task statuses' })
  @ApiResponse({ status: 200, description: 'Task statuses retrieved', type: [TaskStatusResponseDto] })
  @GuestReadable({ scope: 'self' })
  async getTaskStatuses(@CurrentTenant() tenantId: string): Promise<TaskStatusResponseDto[]> {
    return this.service.getTaskStatuses(tenantId);
  }

  @Post('tasks/statuses')
  @ApiOperation({ summary: 'Create a task status' })
  @ApiResponse({ status: 201, description: 'Task status created', type: TaskStatusResponseDto })
  async createTaskStatus(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateTaskStatusDto,
  ): Promise<TaskStatusResponseDto> {
    return this.service.createTaskStatus(tenantId, dto);
  }

  @Patch('tasks/statuses/:id')
  @ApiOperation({ summary: 'Update a task status' })
  @ApiParam({ name: 'id', description: 'Status UUID' })
  @ApiResponse({ status: 200, description: 'Task status updated', type: TaskStatusResponseDto })
  @ApiResponse({ status: 404, description: 'Status not found' })
  async updateTaskStatus(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTaskStatusDto,
  ): Promise<TaskStatusResponseDto> {
    return this.service.updateTaskStatus(tenantId, id, dto);
  }

  @Delete('tasks/statuses/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a task status' })
  @ApiParam({ name: 'id', description: 'Status UUID' })
  @ApiResponse({ status: 204, description: 'Task status deleted' })
  @ApiResponse({ status: 404, description: 'Status not found' })
  async deleteTaskStatus(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.service.deleteTaskStatus(tenantId, id);
  }

  /**
   * ==========================================
   * Project Update Types
   * ==========================================
   */
  @Get('projects/update-types')
  @ApiOperation({ summary: 'Get all project update types' })
  @ApiResponse({ status: 200, description: 'Project update types retrieved', type: [ProjectUpdateTypeResponseDto] })
  @GuestReadable({ scope: 'self' })
  async getProjectUpdateTypes(@CurrentTenant() tenantId: string): Promise<ProjectUpdateTypeResponseDto[]> {
    return this.service.getProjectUpdateTypes(tenantId);
  }

  @Post('projects/update-types')
  @ApiOperation({ summary: 'Create a project update type' })
  @ApiResponse({ status: 201, description: 'Project update type created', type: ProjectUpdateTypeResponseDto })
  async createProjectUpdateType(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateProjectUpdateTypeDto,
  ): Promise<ProjectUpdateTypeResponseDto> {
    return this.service.createProjectUpdateType(tenantId, dto);
  }

  @Patch('projects/update-types/:id')
  @ApiOperation({ summary: 'Update a project update type' })
  @ApiParam({ name: 'id', description: 'Update type UUID' })
  @ApiResponse({ status: 200, description: 'Project update type updated', type: ProjectUpdateTypeResponseDto })
  @ApiResponse({ status: 404, description: 'Update type not found' })
  async updateProjectUpdateType(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProjectUpdateTypeDto,
  ): Promise<ProjectUpdateTypeResponseDto> {
    return this.service.updateProjectUpdateType(tenantId, id, dto);
  }

  @Delete('projects/update-types/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a project update type' })
  @ApiParam({ name: 'id', description: 'Update type UUID' })
  @ApiResponse({ status: 204, description: 'Project update type deleted' })
  @ApiResponse({ status: 404, description: 'Update type not found' })
  async deleteProjectUpdateType(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.service.deleteProjectUpdateType(tenantId, id);
  }
}
