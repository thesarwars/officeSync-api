import { Injectable, Logger, Inject, NotFoundException, forwardRef } from '@nestjs/common';
import { and, eq, gte, isNull, lte, desc, count } from 'drizzle-orm';
import { DRIZZLE_CLIENT, type Database } from '../../core/db';
import { notifications } from './schema/notification.schema';
import { CreateNotificationDto, InternalCreateNotificationDto } from './dto/create-notification.dto';
import { NotificationFiltersDto } from './dto/notification-filters.dto';
import { NotificationType } from './enums/notification-type.enum';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import { NotificationEventDto } from '../websocket/dto/websocket-event.dto';

/**
 * Notification Service
 * Manages notification creation, storage, retrieval, and real-time delivery via WebSocket
 */
@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    @Inject(forwardRef(() => AppWebSocketGateway)) private readonly wsGateway: AppWebSocketGateway,
  ) {}

  /**
   * Get user details for notifications
   * Returns user object with id, displayName, email, and avatarUrl
   * Used by other services to build notification payloads
   */
  async getUserForNotification(userId: string): Promise<{
    id: string;
    displayName: string;
    email: string;
    avatarUrl: string | null;
  }> {
    // Import users from schema dynamically to avoid circular dependencies
    const { users } = await import('../../schema.js');

    const [user] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      // Return minimal info if user not found
      return {
        id: userId,
        displayName: 'Unknown User',
        email: '',
        avatarUrl: null,
      };
    }

    return user;
  }

  /**
   * Create a new notification and optionally emit via WebSocket
   * @param dto Notification data
   * @param emitWs Whether to emit a WebSocket event (default: true). Set to false when
   *              the caller already emits its own domain-specific WS event (e.g. reminder:triggered, email:new)
   */
  async create(dto: CreateNotificationDto, emitWs = true): Promise<any> {
    try {
      // Insert notification into database
      const [notification] = await this.db
        .insert(notifications)
        .values({
          userId: dto.userId,
          tenantId: dto.tenantId,
          type: dto.type as string,
          payload: JSON.stringify(dto.payload) as any,
        })
        .returning();

      this.logger.log(`Notification created: ${notification.id} for user ${dto.userId}`);

      // Emit real-time event via WebSocket (unless caller handles its own WS event)
      if (emitWs) {
        const eventDto: NotificationEventDto = {
          id: notification.id,
          userId: notification.userId,
          type: notification.type,
          payload: typeof notification.payload === 'string' ? JSON.parse(notification.payload) : notification.payload,
          createdAt: notification.createdAt.toISOString(),
        };

        this.wsGateway.emitToUser(dto.userId, 'notification:new', eventDto);
      }

      return notification;
    } catch (error) {
      this.logger.error(`Failed to create notification: ${error.message}`, error.stack);
      throw error;
    }
  }

  /**
   * Create notification (internal use - tenant derived from context)
   * Used by other services to create notifications
   * @param emitWs Whether to emit a WebSocket event (default: true)
   */
  async createInternal(tenantId: string, dto: InternalCreateNotificationDto, emitWs = true): Promise<any> {
    return this.create(
      {
        ...dto,
        tenantId,
      },
      emitWs,
    );
  }

  /**
   * Create multiple notifications for multiple users
   * @param emitWs Whether to emit WebSocket events (default: true)
   */
  async createBatch(
    tenantId: string,
    userIds: string[],
    type: NotificationType,
    payload: Record<string, any>,
    emitWs = true,
  ): Promise<void> {
    try {
      for (const userId of userIds) {
        await this.create(
          {
            userId,
            tenantId,
            type,
            payload,
          },
          emitWs,
        );
      }

      this.logger.log(`Created ${userIds.length} notifications of type ${type}`);
    } catch (error) {
      this.logger.error(`Failed to create batch notifications: ${error.message}`, error.stack);
      throw error;
    }
  }

  /**
   * Find all notifications for a user with filters and pagination
   */
  async findAll(userId: string, tenantId: string, filters: NotificationFiltersDto) {
    const { page = 1, limit = 20, isRead, type, dateFrom, dateTo } = filters;
    const offset = (page - 1) * limit;

    // Build where conditions
    const conditions = [
      eq(notifications.userId, userId),
      eq(notifications.tenantId, tenantId),
      isNull(notifications.deletedAt),
    ];

    if (isRead !== undefined) {
      if (isRead) {
        conditions.push(isNull(notifications.readAt));
      } else {
        conditions.push(isNull(notifications.readAt));
      }
    }

    if (type) {
      conditions.push(eq(notifications.type, type));
    }

    if (dateFrom) {
      conditions.push(gte(notifications.createdAt, new Date(dateFrom)));
    }

    if (dateTo) {
      conditions.push(lte(notifications.createdAt, new Date(dateTo)));
    }

    // Fetch notifications
    const items = await this.db
      .select()
      .from(notifications)
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt))
      .limit(limit)
      .offset(offset);

    // Parse payload JSON
    const parsedItems = items.map((item) => ({
      ...item,
      payload: typeof item.payload === 'string' ? JSON.parse(item.payload) : item.payload,
    }));

    // Count total
    const [result] = await this.db
      .select({ count: count() })
      .from(notifications)
      .where(and(...conditions));

    const total = result?.count ? Number(result.count) : items.length;

    return {
      items: parsedItems,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Find unread notifications for a user
   */
  async findUnread(userId: string, tenantId: string) {
    const items = await this.db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.tenantId, tenantId),
          isNull(notifications.readAt),
          isNull(notifications.deletedAt),
        ),
      )
      .orderBy(desc(notifications.createdAt));

    // Parse payload JSON
    return items.map((item) => ({
      ...item,
      payload: typeof item.payload === 'string' ? JSON.parse(item.payload) : item.payload,
    }));
  }

  /**
   * Find new notifications since a specific timestamp
   */
  async findNew(userId: string, tenantId: string, since: Date) {
    const items = await this.db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.tenantId, tenantId),
          gte(notifications.createdAt, since),
          isNull(notifications.deletedAt),
        ),
      )
      .orderBy(desc(notifications.createdAt));

    // Parse payload JSON
    return items.map((item) => ({
      ...item,
      payload: typeof item.payload === 'string' ? JSON.parse(item.payload) : item.payload,
    }));
  }

  /**
   * Mark notification as read
   */
  async markAsRead(notificationId: string, userId: string, tenantId: string): Promise<void> {
    const [notification] = await this.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.id, notificationId),
          eq(notifications.userId, userId),
          eq(notifications.tenantId, tenantId),
        ),
      )
      .returning();

    if (!notification) {
      throw new NotFoundException('Notification not found');
    }

    this.logger.log(`Notification ${notificationId} marked as read`);

    // Emit WebSocket event
    this.wsGateway.emitToUser(userId, 'notification:read', { notificationId });
  }

  /**
   * Mark multiple notifications as read
   */
  async markMultipleAsRead(notificationIds: string[], userId: string, tenantId: string): Promise<void> {
    for (const notificationId of notificationIds) {
      await this.markAsRead(notificationId, userId, tenantId);
    }
  }

  /**
   * Mark all notifications as read for a user
   */
  async markAllAsRead(userId: string, tenantId: string): Promise<void> {
    await this.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.tenantId, tenantId),
          isNull(notifications.readAt),
          isNull(notifications.deletedAt),
        ),
      );

    this.logger.log(`All notifications marked as read for user ${userId}`);

    // Emit WebSocket event
    this.wsGateway.emitToUser(userId, 'notification:all-read', { timestamp: new Date().toISOString() });
  }

  /**
   * Soft delete notification
   */
  async delete(notificationId: string, userId: string, tenantId: string): Promise<void> {
    const [notification] = await this.db
      .update(notifications)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(notifications.id, notificationId),
          eq(notifications.userId, userId),
          eq(notifications.tenantId, tenantId),
        ),
      )
      .returning();

    if (!notification) {
      throw new NotFoundException('Notification not found');
    }

    this.logger.log(`Notification ${notificationId} deleted`);
  }

  /**
   * Get unread notification count
   */
  async getUnreadCount(userId: string, tenantId: string): Promise<number> {
    const [result] = await this.db
      .select({ count: count() })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.tenantId, tenantId),
          isNull(notifications.readAt),
          isNull(notifications.deletedAt),
        ),
      );

    return result?.count ? Number(result.count) : 0;
  }
}
