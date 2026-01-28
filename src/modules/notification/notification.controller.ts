import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { NotificationService } from './notification.service';
import { NotificationFiltersDto, MarkNotificationsReadDto } from './dto/notification-filters.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';

/**
 * Notification Controller
 * Handles REST API endpoints for notification management
 */
@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
@UseGuards(JwtAuthGuard, TenantGuard)
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  /**
   * Get all notifications with filters and pagination
   */
  @Get()
  @ApiOperation({ summary: 'Get all notifications' })
  @ApiResponse({ status: 200, description: 'Notifications retrieved successfully' })
  async findAll(@Request() req, @Query() filters: NotificationFiltersDto) {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;
    return this.notificationService.findAll(userId, tenantId, filters);
  }

  /**
   * Get unread notifications
   */
  @Get('unread')
  @ApiOperation({ summary: 'Get unread notifications' })
  @ApiResponse({ status: 200, description: 'Unread notifications retrieved successfully' })
  async findUnread(@Request() req) {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;
    return this.notificationService.findUnread(userId, tenantId);
  }

  /**
   * Get new notifications since a specific timestamp
   */
  @Get('new')
  @ApiOperation({ summary: 'Get new notifications since timestamp' })
  @ApiResponse({ status: 200, description: 'New notifications retrieved successfully' })
  async findNew(@Request() req, @Query('since') since?: string) {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;
    const sinceDate = since ? new Date(since) : new Date(Date.now() - 24 * 60 * 60 * 1000); // Default: 24 hours ago
    return this.notificationService.findNew(userId, tenantId, sinceDate);
  }

  /**
   * Get unread notification count
   */
  @Get('unread/count')
  @ApiOperation({ summary: 'Get unread notification count' })
  @ApiResponse({ status: 200, description: 'Unread count retrieved successfully' })
  async getUnreadCount(@Request() req) {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;
    const count = await this.notificationService.getUnreadCount(userId, tenantId);
    return { count };
  }

  /**
   * Mark notification as read
   */
  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Mark notification as read' })
  @ApiResponse({ status: 204, description: 'Notification marked as read' })
  @ApiResponse({ status: 404, description: 'Notification not found' })
  async markAsRead(@Request() req, @Param('id') id: string) {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;
    await this.notificationService.markAsRead(id, userId, tenantId);
  }

  /**
   * Mark multiple notifications as read
   */
  @Post('mark-read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Mark multiple notifications as read' })
  @ApiResponse({ status: 204, description: 'Notifications marked as read' })
  async markMultipleAsRead(@Request() req, @Body() dto: MarkNotificationsReadDto) {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;

    if (dto.notificationIds && dto.notificationIds.length > 0) {
      await this.notificationService.markMultipleAsRead(dto.notificationIds, userId, tenantId);
    }
  }

  /**
   * Mark all notifications as read
   */
  @Post('mark-read-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Mark all notifications as read' })
  @ApiResponse({ status: 204, description: 'All notifications marked as read' })
  async markAllAsRead(@Request() req) {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;
    await this.notificationService.markAllAsRead(userId, tenantId);
  }

  /**
   * Delete notification (soft delete)
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete notification' })
  @ApiResponse({ status: 204, description: 'Notification deleted successfully' })
  @ApiResponse({ status: 404, description: 'Notification not found' })
  async delete(@Request() req, @Param('id') id: string) {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;
    await this.notificationService.delete(id, userId, tenantId);
  }
}
