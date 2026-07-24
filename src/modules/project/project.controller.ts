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
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ProjectService } from './project.service';
import {
  CreateProjectDto,
  UpdateProjectDto,
  ProjectResponseDto,
  LinkEmailDto,
  ProjectEmailResponseDto,
  DeleteProjectQueryDto,
} from './dto/project.dto';
import { ProjectLabelToggleResponseDto } from './dto/label-toggle.dto';
import { ProjectLabelToggleService } from './services/project-label-toggle.service';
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
  ContentFileResponseDto,
  CreateProjectUpdateDto,
  UpdateProjectUpdateDto,
  ProjectUpdateResponseDto,
} from '../content/dto/content.dto';
import { ActivityService } from '../activity/activity.service';
import { GUEST_VISIBLE_ACTIONS } from '../activity/constants/action-types';
import { ActivityFilterDto, ActivityPageResponseDto } from '../activity/dto/activity.dto';
import { GanttService } from '../gantt/gantt.service';
import {
  UpdateGanttTaskDurationDto,
  GanttChartResponseDto,
  CreateGanttLabelEventDto,
  UpdateGanttLabelEventDto,
  GanttLabelEventResponseDto,
} from '../gantt/dto/gantt.dto';
import { TimelineService } from './timeline.service';
import { TimelineQueryDto, TimelineResponseDto } from './dto/timeline.dto';

/**
 * Project Controller
 * Handles HTTP requests for project management
 * All endpoints are tenant-scoped via JWT token
 */
@ApiTags('Projects')
@ApiBearerAuth()
@Controller('projects')
export class ProjectController {
  constructor(
    private readonly service: ProjectService,
    private readonly contentService: ContentService,
    private readonly ganttService: GanttService,
    private readonly timelineService: TimelineService,
    private readonly activityService: ActivityService,
    private readonly labelToggleService: ProjectLabelToggleService,
  ) {}

  /**
   * Create a new project
   */
  @Post()
  @ApiOperation({
    summary: 'Create a new project',
    description: 'Create a new project within the current tenant',
  })
  @ApiResponse({
    status: 201,
    description: 'Project created successfully',
    type: ProjectResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 409, description: 'Project identifier already exists' })
  async create(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() createDto: CreateProjectDto,
  ): Promise<ProjectResponseDto> {
    return this.service.create(tenantId, user.id, createDto);
  }

  /**
   * Get all projects (with optional pagination)
   */
  @Get()
  @ApiOperation({
    summary: 'Get all projects',
    description: 'Retrieve all projects for the current tenant. Optionally paginated using query parameters.',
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
  @ApiQuery({
    name: 'deletedOnly',
    required: false,
    type: String,
    description: 'If "true", return only archived projects (admin-only)',
  })
  @ApiQuery({
    name: 'includeDeleted',
    required: false,
    type: String,
    description: 'If "true", include archived projects (admin-only)',
  })
  @ApiResponse({
    status: 200,
    description: 'Projects retrieved successfully',
    type: [ProjectResponseDto],
  })
  @GuestReadable({ scope: 'projectList' })
  async findAll(
    @CurrentTenant() tenantId: string,
    @GuestProjectIds() guestProjectIds?: string[],
    @Query('search') search?: string,
    @Query('statusId') statusId?: string,
    @Query('priority') priority?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
    @Query('deletedOnly') deletedOnly?: string,
    @Query('includeDeleted') includeDeleted?: string,
  ): Promise<ProjectResponseDto[]> {
    return this.service.findAll(tenantId, {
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
   * Get a single project by ID
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get project by ID',
    description: 'Retrieve a single project by its ID',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Project retrieved successfully',
    type: ProjectResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Project not found' })
  @GuestReadable({ scope: 'project' })
  async findOne(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProjectResponseDto> {
    return this.service.findOne(tenantId, id);
  }

  /**
   * Update a project
   */
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update a project',
    description: 'Update project information',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Project updated successfully',
    type: ProjectResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 404, description: 'Project not found' })
  @ApiResponse({ status: 409, description: 'Project identifier already exists' })
  async update(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateDto: UpdateProjectDto,
  ): Promise<ProjectResponseDto> {
    return this.service.update(tenantId, id, updateDto, user.id);
  }

  /**
   * Delete a project (soft delete)
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Archive a project',
    description: 'Soft delete (archive) a project. Use deleteTasks=true to also archive all tasks.',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiQuery({
    name: 'deleteTasks',
    required: false,
    type: String,
    description: 'If "true", also archive all tasks in this project',
  })
  @ApiResponse({
    status: 204,
    description: 'Project archived successfully',
  })
  @ApiResponse({ status: 404, description: 'Project not found' })
  async remove(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('deleteTasks') deleteTasks?: string,
  ): Promise<void> {
    return this.service.remove(tenantId, id, user.id, deleteTasks === 'true');
  }

  @Post(':id/restore')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore archived project',
    description: 'Restore a previously archived project (requires admin/owner)',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({ status: 200, description: 'Project restored successfully', type: ProjectResponseDto })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Project not found' })
  @ApiResponse({ status: 409, description: 'Project is already active' })
  async restore(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProjectResponseDto> {
    return this.service.restore(tenantId, id);
  }

  // ============================================================
  // Labels
  // ============================================================

  /**
   * Get all active labels for a project
   */
  @Get(':id/labels')
  @ApiOperation({
    summary: 'Get active labels',
    description: 'Retrieve all currently active labels for a project with full details',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Active labels retrieved successfully',
    type: [ProjectLabelToggleResponseDto],
  })
  @ApiResponse({ status: 404, description: 'Project not found' })
  @GuestReadable({ scope: 'project' })
  async getActiveLabels(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProjectLabelToggleResponseDto[]> {
    return this.labelToggleService.getActiveLabels(tenantId, id);
  }

  /**
   * Toggle a label on/off for a project
   */
  @Post(':projectId/labels/:labelId/toggle')
  @ApiOperation({
    summary: 'Toggle label',
    description: 'Toggle a label on or off for a project. If active, deactivates it; if inactive, activates it.',
  })
  @ApiParam({ name: 'projectId', description: 'Project UUID' })
  @ApiParam({ name: 'labelId', description: 'Label UUID' })
  @ApiResponse({
    status: 200,
    description: 'Label toggled successfully',
    type: ProjectLabelToggleResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Project or label not found' })
  async toggleLabel(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('labelId', ParseUUIDPipe) labelId: string,
  ): Promise<ProjectLabelToggleResponseDto> {
    return this.labelToggleService.toggleLabel(tenantId, projectId, labelId, user.id);
  }

  // ============================================================
  // Timeline
  // ============================================================

  /**
   * Get project timeline
   * Returns a unified timeline of all project events:
   * - Project updates
   * - Comments
   * - Notes
   * - Files uploaded
   * - Tasks created
   */
  @Get(':id/timeline')
  @ApiOperation({
    summary: 'Get project timeline',
    description:
      'Retrieve unified timeline of project updates, comments, notes, files, and task creations, ordered by creation time (descending)',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Timeline retrieved successfully',
    type: TimelineResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Project not found' })
  @GuestReadable({ scope: 'project' })
  async getTimeline(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: TimelineQueryDto,
  ): Promise<TimelineResponseDto> {
    return this.timelineService.getProjectTimeline(tenantId, id, query);
  }

  // ============================================================
  // Activities
  // ============================================================

  /**
   * Get project activities with filtering and pagination
   */
  @Get(':id/activities')
  @ApiOperation({
    summary: 'Get project activities',
    description:
      'Retrieve activity log for a project with optional filters (action types, actor, date range) and pagination',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Activities retrieved successfully',
    type: ActivityPageResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Project not found' })
  @GuestReadable({ scope: 'project' })
  async getActivities(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() filters: ActivityFilterDto,
    @GuestProjectIds() guestProjectIds?: string[],
  ): Promise<ActivityPageResponseDto> {
    // A guest (guestProjectIds is set only for guests) sees only non-sensitive activity types.
    const allowedActions = guestProjectIds ? GUEST_VISIBLE_ACTIONS : undefined;
    return this.activityService.findByEntity(tenantId, 'project', id, filters, allowedActions);
  }

  // ============================================================
  // Email Linking
  // ============================================================

  /**
   * Link an email conversation to a project
   */
  @Post(':id/emails')
  @ApiOperation({
    summary: 'Link email to project',
    description: 'Link an email conversation to a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 201,
    description: 'Email linked successfully',
    type: ProjectEmailResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Project not found' })
  @ApiResponse({ status: 409, description: 'Email already linked to this project' })
  async linkEmail(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() linkDto: LinkEmailDto,
  ): Promise<ProjectEmailResponseDto> {
    return this.service.linkEmail(tenantId, id, user.id, linkDto);
  }

  /**
   * Get all linked emails for a project
   */
  @Get(':id/emails')
  @ApiOperation({
    summary: 'Get linked emails',
    description: 'Retrieve all email conversations linked to a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Linked emails retrieved successfully',
    type: [ProjectEmailResponseDto],
  })
  @ApiResponse({ status: 404, description: 'Project not found' })
  async getLinkedEmails(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProjectEmailResponseDto[]> {
    return this.service.getLinkedEmails(tenantId, id, user.id);
  }

  /**
   * Unlink an email conversation from a project
   */
  @Delete(':id/emails/:conversationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Unlink email from project',
    description: 'Remove the link between an email conversation and a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiParam({ name: 'conversationId', description: 'Email conversation ID' })
  @ApiResponse({
    status: 204,
    description: 'Email unlinked successfully',
  })
  @ApiResponse({ status: 404, description: 'Project or email link not found' })
  async unlinkEmail(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('conversationId') conversationId: string,
  ): Promise<void> {
    return this.service.unlinkEmail(tenantId, id, conversationId);
  }

  // ============================================================
  // Comments
  // ============================================================

  /**
   * Get all comments for a project
   */
  @Get(':id/comments')
  @ApiOperation({
    summary: 'Get project comments',
    description: 'Retrieve all comments for a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Comments retrieved successfully',
    type: [CommentResponseDto],
  })
  @GuestReadable({ scope: 'project' })
  async getComments(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CommentResponseDto[]> {
    return this.contentService.getComments(tenantId, 'project', id);
  }

  /**
   * Create a comment on a project
   */
  @Post(':id/comments')
  @ApiOperation({
    summary: 'Create project comment',
    description: 'Add a comment to a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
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
    return this.contentService.createComment('project', id, user.id, createDto);
  }

  /**
   * Update a comment
   */
  @Patch(':id/comments/:commentId')
  @ApiOperation({
    summary: 'Update comment',
    description: 'Update a project comment',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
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
    description: 'Delete a project comment',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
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
   * Get all notes for a project
   */
  @Get(':id/notes')
  @ApiOperation({
    summary: 'Get project notes',
    description: 'Retrieve all notes for a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Notes retrieved successfully',
    type: [NoteResponseDto],
  })
  @GuestReadable({ scope: 'project' })
  async getNotes(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<NoteResponseDto[]> {
    return this.contentService.getNotes(tenantId, 'project', id);
  }

  /**
   * Create a note on a project
   */
  @Post(':id/notes')
  @ApiOperation({
    summary: 'Create project note',
    description: 'Add a note to a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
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
    return this.contentService.createNote('project', id, user.id, createDto);
  }

  /**
   * Update a note
   */
  @Patch(':id/notes/:noteId')
  @ApiOperation({
    summary: 'Update note',
    description: 'Update a project note',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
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
    description: 'Delete a project note',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiParam({ name: 'noteId', description: 'Note UUID' })
  @ApiResponse({ status: 204, description: 'Note deleted successfully' })
  async deleteNote(@Param('noteId', ParseUUIDPipe) noteId: string, @CurrentUser() user: JwtPayload): Promise<void> {
    return this.contentService.deleteNote(noteId, user.id);
  }

  // ============================================================
  // Files
  // ============================================================

  /**
   * Get all files for a project
   */
  @Get(':id/files')
  @ApiOperation({
    summary: 'Get project files',
    description: 'Retrieve all files for a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Files retrieved successfully',
    type: [ContentFileResponseDto],
  })
  @GuestReadable({ scope: 'project' })
  async getFiles(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ContentFileResponseDto[]> {
    return this.contentService.getFiles(tenantId, 'project', id);
  }

  // ============================================================
  // Project Updates
  // ============================================================

  /**
   * Get all updates for a project
   */
  @Get(':id/updates')
  @ApiOperation({
    summary: 'Get project updates',
    description: 'Retrieve all updates for a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Updates retrieved successfully',
    type: [ProjectUpdateResponseDto],
  })
  @GuestReadable({ scope: 'project' })
  async getUpdates(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProjectUpdateResponseDto[]> {
    return this.contentService.getProjectUpdates(tenantId, id);
  }

  /**
   * Create a project update
   */
  @Post(':id/updates')
  @ApiOperation({
    summary: 'Create project update',
    description: 'Post a new update for a project',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 201,
    description: 'Update created successfully',
    type: ProjectUpdateResponseDto,
  })
  async createUpdate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @Body() createDto: CreateProjectUpdateDto,
  ): Promise<ProjectUpdateResponseDto> {
    return this.contentService.createProjectUpdate(id, user.id, createDto);
  }

  /**
   * Update a project update
   */
  @Patch(':id/updates/:updateId')
  @ApiOperation({
    summary: 'Update project update',
    description: 'Modify an existing project update',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiParam({ name: 'updateId', description: 'Update UUID' })
  @ApiResponse({
    status: 200,
    description: 'Update modified successfully',
    type: ProjectUpdateResponseDto,
  })
  async updateUpdate(
    @Param('updateId', ParseUUIDPipe) updateId: string,
    @CurrentUser() user: JwtPayload,
    @Body() updateDto: UpdateProjectUpdateDto,
  ): Promise<ProjectUpdateResponseDto> {
    return this.contentService.updateProjectUpdate(updateId, user.id, updateDto);
  }

  /**
   * Delete a project update
   */
  @Delete(':id/updates/:updateId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete project update',
    description: 'Delete a project update',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiParam({ name: 'updateId', description: 'Update UUID' })
  @ApiResponse({ status: 204, description: 'Update deleted successfully' })
  async deleteUpdate(
    @Param('updateId', ParseUUIDPipe) updateId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<void> {
    return this.contentService.deleteProjectUpdate(updateId, user.id);
  }

  // ============================================================
  // Gantt Chart
  // ============================================================

  /**
   * Get gantt chart data for a project
   */
  @Get(':id/gantt')
  @ApiOperation({
    summary: 'Get gantt chart data',
    description: 'Retrieve all gantt chart data including tasks and label events',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiResponse({
    status: 200,
    description: 'Gantt data retrieved successfully',
    type: GanttChartResponseDto,
  })
  @GuestReadable({ scope: 'project' })
  async getGanttData(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<GanttChartResponseDto> {
    return this.ganttService.getGanttData(tenantId, id);
  }

  /**
   * Update task duration in gantt chart
   */
  @Patch(':id/gantt/tasks/:taskId')
  @ApiOperation({
    summary: 'Update task duration',
    description: 'Update the start and end time of a task in the gantt chart',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiParam({ name: 'taskId', description: 'Task UUID' })
  @ApiResponse({
    status: 200,
    description: 'Task duration updated successfully',
  })
  async updateTaskDuration(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() updateDto: UpdateGanttTaskDurationDto,
  ): Promise<void> {
    await this.ganttService.updateTaskDuration(tenantId, id, taskId, updateDto);
  }

  /**
   * Update a label event
   */
  @Patch(':id/gantt/labels/:labelId/events/:eventId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Update label event',
    description: 'Update an existing label event in the gantt chart',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiParam({ name: 'labelId', description: 'Label UUID' })
  @ApiParam({ name: 'eventId', description: 'Event UUID' })
  @ApiResponse({ status: 204, description: 'Label event updated successfully' })
  async updateLabelEvent(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('labelId', ParseUUIDPipe) labelId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() updateDto: UpdateGanttLabelEventDto,
  ): Promise<void> {
    return this.ganttService.updateLabelEvent(tenantId, id, labelId, eventId, user.id, updateDto);
  }

  /**
   * Delete a label event
   */
  @Delete(':id/gantt/labels/:labelId/events/:eventId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete label event',
    description: 'Delete a label event from the gantt chart',
  })
  @ApiParam({ name: 'id', description: 'Project UUID' })
  @ApiParam({ name: 'labelId', description: 'Label UUID' })
  @ApiParam({ name: 'eventId', description: 'Event UUID' })
  @ApiResponse({ status: 204, description: 'Label event deleted successfully' })
  async deleteLabelEvent(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('labelId', ParseUUIDPipe) labelId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
  ): Promise<void> {
    return this.ganttService.deleteLabelEvent(tenantId, id, labelId, eventId, user.id);
  }
}
