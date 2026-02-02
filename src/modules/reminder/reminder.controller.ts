import { Controller, Get, Post, Patch, Delete, Body, Param, Query, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { ReminderService } from './reminder.service';
import { CurrentUser, CurrentTenant } from '../../common/decorators';
import type { JwtPayload } from '../../common/decorators';
import {
  CreateGeneralReminderDto,
  UpdateReminderDto,
  ReminderDto,
  GetRemindersQueryDto,
  ReminderStatusActionDto,
} from './dto/reminder.dto';

/**
 * Reminder Controller
 * Handles CRUD operations for general reminders
 * Email-specific reminder endpoints remain in the email controller
 */
@ApiTags('Reminders')
@ApiBearerAuth()
@Controller('reminders')
export class ReminderController {
  constructor(private readonly service: ReminderService) {}

  /**
   * Create a new general reminder
   */
  @Post()
  @ApiOperation({
    summary: 'Create a new general reminder',
    description:
      'Create a general reminder with a specific datetime. (Email-specific reminders are created via email endpoints.)',
  })
  @ApiResponse({
    status: 201,
    description: 'Reminder created successfully',
    type: ReminderDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
  })
  async createReminder(
    @CurrentUser() user: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateGeneralReminderDto,
  ): Promise<ReminderDto> {
    return this.service.createGeneralReminder(user.id, tenantId, dto);
  }

  /**
   * Get all reminders for the current user
   */
  @Get()
  @ApiOperation({
    summary: 'Get all reminders',
    description: 'Retrieve all reminders for the current user. Supports filtering by status and type.',
  })
  @ApiResponse({
    status: 200,
    description: 'Reminders retrieved successfully',
    type: [ReminderDto],
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
  })
  async getReminders(
    @CurrentUser() user: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Query() query: GetRemindersQueryDto,
  ): Promise<ReminderDto[]> {
    return this.service.getReminders(user.id, tenantId, query);
  }

  /**
   * Get a specific reminder by ID
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get reminder by ID',
    description: 'Retrieve a specific reminder by its ID',
  })
  @ApiParam({
    name: 'id',
    description: 'Reminder ID',
    type: 'string',
  })
  @ApiResponse({
    status: 200,
    description: 'Reminder retrieved successfully',
    type: ReminderDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Reminder not found',
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
  })
  async getReminderById(
    @CurrentUser() user: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Param('id') id: string,
  ): Promise<ReminderDto> {
    return this.service.getReminderById(id, user.id, tenantId);
  }

  /**
   * Update a reminder
   */
  @Patch(':id')
  @ApiOperation({
    summary: 'Update reminder',
    description: 'Update the trigger time, title, or notes of an existing reminder',
  })
  @ApiParam({
    name: 'id',
    description: 'Reminder ID',
    type: 'string',
  })
  @ApiResponse({
    status: 200,
    description: 'Reminder updated successfully',
    type: ReminderDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Reminder not found',
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
  })
  async updateReminder(
    @CurrentUser() user: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Param('id') id: string,
    @Body() dto: UpdateReminderDto,
  ): Promise<ReminderDto> {
    const updates: any = {};
    if (dto.triggerAt) {
      updates.triggerAt = new Date(dto.triggerAt);
    }
    if (dto.title !== undefined) {
      updates.title = dto.title;
    }
    if (dto.note !== undefined) {
      updates.note = dto.note;
    }

    return this.service.updateReminder(id, user.id, tenantId, updates);
  }

  /**
   * Cancel a reminder
   */
  @Post(':id/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Cancel reminder',
    description: 'Cancel a scheduled reminder by marking it as canceled',
  })
  @ApiParam({
    name: 'id',
    description: 'Reminder ID',
    type: 'string',
  })
  @ApiResponse({
    status: 204,
    description: 'Reminder canceled successfully',
  })
  @ApiResponse({
    status: 404,
    description: 'Reminder not found',
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
  })
  async cancelReminder(
    @CurrentUser() user: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Param('id') id: string,
  ): Promise<void> {
    await this.service.cancelReminder(id, user.id, tenantId);
  }

  /**
   * Mark reminder as completed
   */
  @Post(':id/complete')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mark reminder as completed',
    description: 'Mark a reminder as completed. Optionally provide a note.',
  })
  @ApiParam({
    name: 'id',
    description: 'Reminder ID',
    type: 'string',
  })
  @ApiResponse({
    status: 204,
    description: 'Reminder marked as completed',
  })
  @ApiResponse({
    status: 404,
    description: 'Reminder not found',
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
  })
  async completeReminder(
    @CurrentUser() user: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Param('id') id: string,
    @Body() dto: ReminderStatusActionDto,
  ): Promise<void> {
    await this.service.completeReminder(id, user.id, tenantId, dto.note);
  }

  /**
   * Mark reminder as skipped
   */
  @Post(':id/skip')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mark reminder as skipped',
    description: 'Mark a reminder as skipped. Optionally provide a note.',
  })
  @ApiParam({
    name: 'id',
    description: 'Reminder ID',
    type: 'string',
  })
  @ApiResponse({
    status: 204,
    description: 'Reminder marked as skipped',
  })
  @ApiResponse({
    status: 404,
    description: 'Reminder not found',
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
  })
  async skipReminder(
    @CurrentUser() user: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Param('id') id: string,
    @Body() dto: ReminderStatusActionDto,
  ): Promise<void> {
    await this.service.skipReminder(id, user.id, tenantId, dto.note);
  }

  /**
   * Delete a reminder (soft delete)
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete reminder',
    description: 'Soft delete a reminder. The reminder will be marked as deleted but not removed from the database.',
  })
  @ApiParam({
    name: 'id',
    description: 'Reminder ID',
    type: 'string',
  })
  @ApiResponse({
    status: 204,
    description: 'Reminder deleted successfully',
  })
  @ApiResponse({
    status: 404,
    description: 'Reminder not found',
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
  })
  async deleteReminder(
    @CurrentUser() user: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Param('id') id: string,
  ): Promise<void> {
    await this.service.deleteReminder(id, user.id, tenantId);
  }
}
