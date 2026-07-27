import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam, ApiQuery } from '@nestjs/swagger';
import { TaskService } from './task.service';
import {
  CreateTaskDto,
  UpdateTaskDto,
  TaskResponseDto,
  LinkMessageDto,
  TaskEmailResponseDto,
  DeleteTaskQueryDto,
} from './dto/task.dto';
import { TaskLabelToggleResponseDto } from './dto/label-toggle.dto';
import { TaskLabelToggleService } from './services/task-label-toggle.service';
import { GanttService } from '../gantt/gantt.service';
import {
  GanttTaskResponseDto,
  TaskGanttChartResponseDto,
  UpdateGanttTaskDurationDto,
  UpdateGanttLabelEventDto,
} from '../gantt/dto/gantt.dto';
import {
  CurrentTenant,
  CurrentUser,
  Roles,
  GuestReadable,
  GuestProjectIds,
  type JwtPayload,
} from '../../common/decorators';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ContentService } from '../content/content.service';
import {
  CreateCommentDto,
  UpdateCommentDto,
  CommentResponseDto,
  CreateNoteDto,
  UpdateNoteDto,
  NoteResponseDto,
  UploadFileDto,
  ContentFileResponseDto,
} from '../content/dto/content.dto';
import { ActivityService } from '../activity/activity.service';
import { GUEST_VISIBLE_ACTIONS } from '../activity/constants/action-types';
import { ActivityFilterDto, ActivityPageResponseDto } from '../activity/dto/activity.dto';

/**
 * Task Controller
 * Handles HTTP requests for task management
 * All endpoints are tenant-scoped via JWT token
 */
@ApiTags('Tasks')
@ApiBearerAuth()
@Controller('tasks')
export class TaskController {
  constructor(
    private readonly service: TaskService,
    private readonly contentService: ContentService,
    private readonly activityService: ActivityService,
    private readonly labelToggleService: TaskLabelToggleService,
    private readonly ganttService: GanttService,
  ) {}

  /**
   * Create a new task
   */
  @Post()
  @ApiOperation({
    summary: 'Create a new task',
    description: 'Create a new task within the current tenant. Task identifier will be auto-generated.',
  })
  @ApiResponse({
    status: 201,
    description: 'Task created successfully',
    type: TaskResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  async create(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() createDto: CreateTaskDto,
  ): Promise<TaskResponseDto> {
    return this.service.create(tenantId, user.id, createDto);
  }

  /**
   * Get all tasks (optionally filtered by projectId, with optional pagination)
   */
  @Get()
  @ApiOperation({
    summary: 'Get all tasks',
    description: 'Retrieve all tasks for the current tenant, optionally filtered by project and paginated',
  })
  @ApiQuery({ name: 'projectId', required: false, description: 'Filter tasks by project UUID' })
  @ApiQuery({
    name: 'parentOnly',
    required: false,
    type: Boolean,
    description: 'If true, return only parent tasks (exclude sub-tasks)',
  })
  @ApiQuery({
    name: 'parentTaskId',
    required: false,
    type: String,
    description: 'Filter sub-tasks by parent task UUID',
  })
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
  @ApiQuery({
    name: 'deletedOnly',
    required: false,
    type: String,
    description: 'If "true", return only archived tasks (admin-only)',
  })
  @ApiQuery({
    name: 'includeDeleted',
    required: false,
    type: String,
    description: 'If "true", include archived tasks (admin-only)',
  })
  @ApiResponse({
    status: 200,
    description: 'Tasks retrieved successfully',
    type: [TaskResponseDto],
  })
  @GuestReadable({ scope: 'taskList' })
  async findAll(
    @CurrentTenant() tenantId: string,
    @GuestProjectIds() guestProjectIds?: string[],
    @Query('projectId') projectId?: string,
    @Query('parentOnly') parentOnly?: string,
    @Query('parentTaskId') parentTaskId?: string,
    @Query('search') search?: string,
    @Query('statusId') statusId?: string,
    @Query('priority') priority?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
    @Query('deletedOnly') deletedOnly?: string,
    @Query('includeDeleted') includeDeleted?: string,
  ): Promise<TaskResponseDto[]> {
    return this.service.findAll(tenantId, projectId, {
      parentOnly: parentOnly === 'true',
      parentTaskId,
      search,
      statusId,
      priority,
      page,
      limit,
      sortBy,
      sortOrder,
      deletedOnly: deletedOnly === 'true',
      includeDeleted: includeDeleted === 'true',
      // Set only for guests (by GuestScopeGuard); restricts the list to their project set.
      allowedProjectIds: guestProjectIds,
    });
  }

  /**
   * Get a single task by ID
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get task by ID',
    description: 'Retrieve a single task by its ID',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Task retrieved successfully',
    type: TaskResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Task not found' })
  @GuestReadable({ scope: 'task' })
  async findOne(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string): Promise<TaskResponseDto> {
    return this.service.findOne(tenantId, id);
  }

  /**
   * Get all sub-tasks of a task
   */
  @Get(':id/subtasks')
  @ApiOperation({
    summary: 'Get sub-tasks',
    description: 'Retrieve all sub-tasks of a parent task',
  })
  @ApiParam({ name: 'id', description: 'Parent task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Sub-tasks retrieved successfully',
    type: [TaskResponseDto],
  })
  @ApiResponse({ status: 404, description: 'Parent task not found' })
  @GuestReadable({ scope: 'task' })
  async findSubTasks(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TaskResponseDto[]> {
    return this.service.findSubTasks(tenantId, id);
  }

  /**
   * Update a task
   */
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update a task',
    description: 'Update task information',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Task updated successfully',
    type: TaskResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 404, description: 'Task not found' })
  async update(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateDto: UpdateTaskDto,
  ): Promise<TaskResponseDto> {
    return this.service.update(tenantId, id, updateDto, user.id);
  }

  /**
   * Delete a task (soft delete)
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Archive a task',
    description: 'Soft delete (archive) a task. Use deleteSubTasks=true to also archive sub-tasks.',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiQuery({
    name: 'deleteSubTasks',
    required: false,
    type: String,
    description: 'If "true", also archive all sub-tasks',
  })
  @ApiResponse({
    status: 204,
    description: 'Task archived successfully',
  })
  @ApiResponse({ status: 400, description: 'Task has sub-tasks (use deleteSubTasks=true)' })
  @ApiResponse({ status: 404, description: 'Task not found' })
  async remove(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('deleteSubTasks') deleteSubTasks?: string,
  ): Promise<void> {
    return this.service.remove(tenantId, id, user.id, deleteSubTasks === 'true');
  }

  @Post(':id/restore')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore archived task',
    description: 'Restore a previously archived task (requires admin/owner). Parent task and project must be active.',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({ status: 200, description: 'Task restored successfully', type: TaskResponseDto })
  @ApiResponse({ status: 400, description: 'Parent task or project is archived' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Task not found' })
  @ApiResponse({ status: 409, description: 'Task is already active' })
  async restore(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string): Promise<TaskResponseDto> {
    return this.service.restore(tenantId, id);
  }

  // ============================================================
  // Labels
  // ============================================================

  /**
   * Get all active labels for a task
   */
  @Get(':id/labels')
  @ApiOperation({
    summary: 'Get active labels',
    description: 'Retrieve all currently active labels for a task with full details',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Active labels retrieved successfully',
    type: [TaskLabelToggleResponseDto],
  })
  @ApiResponse({ status: 404, description: 'Task not found' })
  @GuestReadable({ scope: 'task' })
  async getActiveLabels(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TaskLabelToggleResponseDto[]> {
    return this.labelToggleService.getActiveLabels(tenantId, id);
  }

  /**
   * Toggle a label on/off for a task
   */
  @Post(':taskId/labels/:labelId/toggle')
  @ApiOperation({
    summary: 'Toggle label',
    description: 'Toggle a label on or off for a task. If active, deactivates it; if inactive, activates it.',
  })
  @ApiParam({ name: 'taskId', description: 'Task UUID' })
  @ApiParam({ name: 'labelId', description: 'Label UUID' })
  @ApiResponse({
    status: 200,
    description: 'Label toggled successfully',
    type: TaskLabelToggleResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Task or label not found' })
  async toggleLabel(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Param('labelId', ParseUUIDPipe) labelId: string,
  ): Promise<TaskLabelToggleResponseDto> {
    return this.labelToggleService.toggleLabel(tenantId, taskId, labelId, user.id);
  }

  // ============================================================
  // Activities
  // ============================================================

  /**
   * Get task activities with filtering and pagination
   */
  @Get(':id/activities')
  @ApiOperation({
    summary: 'Get task activities',
    description:
      'Retrieve activity log for a task with optional filters (action types, actor, date range) and pagination',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Activities retrieved successfully',
    type: ActivityPageResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Task not found' })
  @GuestReadable({ scope: 'task' })
  async getActivities(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() filters: ActivityFilterDto,
    @GuestProjectIds() guestProjectIds?: string[],
  ): Promise<ActivityPageResponseDto> {
    // A guest (guestProjectIds is set only for guests) sees only non-sensitive activity types.
    const allowedActions = guestProjectIds ? GUEST_VISIBLE_ACTIONS : undefined;
    return this.activityService.findByEntity(tenantId, 'task', id, filters, allowedActions);
  }

  // ============================================================
  // Email Messages
  // ============================================================

  /**
   * Link an email message to a task
   */
  @Post(':id/messages')
  @ApiOperation({
    summary: 'Link email message to task',
    description: 'Link an email message to a task',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 201,
    description: 'Message linked successfully',
    type: TaskEmailResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Task not found' })
  @ApiResponse({ status: 409, description: 'Message already linked to this task' })
  async linkMessage(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() linkDto: LinkMessageDto,
  ): Promise<TaskEmailResponseDto> {
    return this.service.linkMessage(tenantId, id, user.id, linkDto);
  }

  /**
   * Get all linked messages for a task
   */
  @Get(':id/messages')
  @ApiOperation({
    summary: 'Get linked messages',
    description: 'Retrieve all email messages linked to a task with full message data',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Linked messages retrieved successfully',
    type: [TaskEmailResponseDto],
  })
  @ApiResponse({ status: 404, description: 'Task not found' })
  async getLinkedMessages(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TaskEmailResponseDto[]> {
    return this.service.getLinkedMessages(tenantId, id, user.id);
  }

  /**
   * Unlink an email message from a task
   */
  @Delete(':id/messages/:messageId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Unlink email message from task',
    description: 'Remove the link between an email message and a task',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiParam({ name: 'messageId', description: 'Email message ID' })
  @ApiResponse({
    status: 204,
    description: 'Message unlinked successfully',
  })
  @ApiResponse({ status: 404, description: 'Task or message link not found' })
  async unlinkMessage(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId') messageId: string,
  ): Promise<void> {
    return this.service.unlinkMessage(tenantId, id, messageId);
  }

  // ============================================================
  // Comments
  // ============================================================

  /**
   * Get all comments for a task
   */
  @Get(':id/comments')
  @ApiOperation({
    summary: 'Get task comments',
    description: 'Retrieve all comments for a task',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Comments retrieved successfully',
    type: [CommentResponseDto],
  })
  @GuestReadable({ scope: 'task' })
  async getComments(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CommentResponseDto[]> {
    return this.contentService.getComments(tenantId, 'task', id);
  }

  /**
   * Create a comment on a task
   */
  @Post(':id/comments')
  @ApiOperation({
    summary: 'Create task comment',
    description: 'Add a comment to a task',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 201,
    description: 'Comment created successfully',
    type: CommentResponseDto,
  })
  async createComment(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @Body() createDto: CreateCommentDto,
  ): Promise<CommentResponseDto> {
    return this.contentService.createComment('task', id, user.id, createDto);
  }

  /**
   * Update a comment
   */
  @Patch(':id/comments/:commentId')
  @ApiOperation({
    summary: 'Update comment',
    description: 'Update a task comment',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiParam({ name: 'commentId', description: 'Comment UUID' })
  @ApiResponse({
    status: 200,
    description: 'Comment updated successfully',
    type: CommentResponseDto,
  })
  async updateComment(
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @CurrentUser() user: JwtPayload,
    @Body() updateDto: UpdateCommentDto,
  ): Promise<CommentResponseDto> {
    return this.contentService.updateComment(commentId, user.id, updateDto);
  }

  /**
   * Delete a comment
   */
  @Delete(':id/comments/:commentId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete comment',
    description: 'Delete a task comment',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiParam({ name: 'commentId', description: 'Comment UUID' })
  @ApiResponse({ status: 204, description: 'Comment deleted successfully' })
  async deleteComment(
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<void> {
    return this.contentService.deleteComment(commentId, user.id);
  }

  // ============================================================
  // Notes
  // ============================================================

  /**
   * Get all notes for a task
   */
  @Get(':id/notes')
  @ApiOperation({
    summary: 'Get task notes',
    description: 'Retrieve all notes for a task',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Notes retrieved successfully',
    type: [NoteResponseDto],
  })
  @GuestReadable({ scope: 'task' })
  async getNotes(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<NoteResponseDto[]> {
    return this.contentService.getNotes(tenantId, 'task', id);
  }

  /**
   * Create a note on a task
   */
  @Post(':id/notes')
  @ApiOperation({
    summary: 'Create task note',
    description: 'Add a note to a task',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 201,
    description: 'Note created successfully',
    type: NoteResponseDto,
  })
  async createNote(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @Body() createDto: CreateNoteDto,
  ): Promise<NoteResponseDto> {
    return this.contentService.createNote('task', id, user.id, createDto);
  }

  /**
   * Update a note
   */
  @Patch(':id/notes/:noteId')
  @ApiOperation({
    summary: 'Update note',
    description: 'Update a task note',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiParam({ name: 'noteId', description: 'Note UUID' })
  @ApiResponse({
    status: 200,
    description: 'Note updated successfully',
    type: NoteResponseDto,
  })
  async updateNote(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @CurrentUser() user: JwtPayload,
    @Body() updateDto: UpdateNoteDto,
  ): Promise<NoteResponseDto> {
    return this.contentService.updateNote(noteId, user.id, updateDto);
  }

  /**
   * Delete a note
   */
  @Delete(':id/notes/:noteId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete note',
    description: 'Delete a task note',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiParam({ name: 'noteId', description: 'Note UUID' })
  @ApiResponse({ status: 204, description: 'Note deleted successfully' })
  async deleteNote(@Param('noteId', ParseUUIDPipe) noteId: string, @CurrentUser() user: JwtPayload): Promise<void> {
    return this.contentService.deleteNote(noteId, user.id);
  }

  // ============================================================
  // Files
  // ============================================================

  /**
   * Get all files for a task
   */
  @Get(':id/files')
  @ApiOperation({
    summary: 'Get task files',
    description: 'Retrieve all files for a task',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Files retrieved successfully',
    type: [ContentFileResponseDto],
  })
  @GuestReadable({ scope: 'task' })
  async getFiles(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ContentFileResponseDto[]> {
    return this.contentService.getFiles(tenantId, 'task', id);
  }

  // ============================================================
  // Gantt Chart
  // ============================================================

  /**
   * Get gantt chart data for a task
   */
  @Get(':id/gantt')
  @ApiOperation({
    summary: 'Get task gantt chart data',
    description: 'Retrieve gantt chart data for a single task including its own timeline and label toggle history',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Gantt data retrieved successfully',
    type: TaskGanttChartResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Task not found' })
  @GuestReadable({ scope: 'task' })
  async getGanttData(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TaskGanttChartResponseDto> {
    return this.ganttService.getTaskGanttData(tenantId, id);
  }

  /**
   * Update task duration in gantt chart
   */
  @Patch(':id/gantt/tasks/:taskId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update task duration',
    description: 'Update task start and/or end date directly in tasks table',
  })
  @ApiParam({ name: 'id', description: 'Parent task UUID (gantt scope)' })
  @ApiParam({ name: 'taskId', description: 'Task or sub-task UUID to update' })
  @ApiResponse({
    status: 200,
    description: 'Task duration updated successfully',
    type: GanttTaskResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input or task does not belong to parent' })
  @ApiResponse({ status: 404, description: 'Task not found' })
  async updateTaskDuration(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: UpdateGanttTaskDurationDto,
  ): Promise<GanttTaskResponseDto> {
    // Validate taskId is either the parent itself or a direct sub-task
    const task = await this.service.validateTaskBelongsToParent(tenantId, id, taskId);
    return this.ganttService.updateTaskDuration(tenantId, task.projectId || null, taskId, dto);
  }

  /**
   * Update label event in gantt chart
   */
  @Patch(':id/gantt/labels/:labelId/events/:eventId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update label event',
    description: 'Update label event active from/to dates directly in task_label_toggles table',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiParam({ name: 'labelId', description: 'Label UUID' })
  @ApiParam({ name: 'eventId', description: 'Event UUID' })
  @ApiResponse({
    status: 200,
    description: 'Label event updated successfully',
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 404, description: 'Task or event not found' })
  async updateLabelEvent(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('labelId', ParseUUIDPipe) labelId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: UpdateGanttLabelEventDto,
  ): Promise<void> {
    return this.ganttService.updateTaskLabelEvent(tenantId, id, labelId, eventId, user.id, dto);
  }

  /**
   * Delete label event from gantt chart
   */
  @Delete(':id/gantt/labels/:labelId/events/:eventId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete label event',
    description: 'Soft delete a label event from task_label_toggles table',
  })
  @ApiParam({ name: 'id', description: 'Task UUID' })
  @ApiParam({ name: 'labelId', description: 'Label UUID' })
  @ApiParam({ name: 'eventId', description: 'Event UUID' })
  @ApiResponse({
    status: 204,
    description: 'Label event deleted successfully',
  })
  @ApiResponse({ status: 404, description: 'Task or event not found' })
  async deleteLabelEvent(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('labelId', ParseUUIDPipe) labelId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
  ): Promise<void> {
    return this.ganttService.deleteTaskLabelEvent(tenantId, id, labelId, eventId, user.id);
  }
}
