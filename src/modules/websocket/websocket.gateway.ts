import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import { REDIS_CONNECTION } from '../../core/queue/queue.module';
import { WsAuthMiddleware } from './middleware/ws-auth.middleware';
import { PresenceService } from './services/presence.service';
import { RoomService } from './services/room.service';
import { PresenceStatus, PresenceEventDto } from './dto/websocket-event.dto';

/**
 * WebSocket Gateway
 * Central Socket.IO gateway with Redis adapter for horizontal scaling
 * Handles real-time notifications, presence tracking, and chat functionality
 */
@WebSocketGateway({
  cors: {
    origin: process.env.WS_CORS_ORIGIN || '*',
    credentials: true,
  },
  transports: ['websocket', 'polling'],
  path: process.env.WS_PATH || '/socket.io',
})
export class AppWebSocketGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(AppWebSocketGateway.name);

  constructor(
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    private readonly configService: ConfigService,
    private readonly presenceService: PresenceService,
    private readonly roomService: RoomService,
  ) {}

  /**
   * Initialize WebSocket gateway with Redis adapter
   */
  afterInit(server: Server) {
    // Create Redis pub/sub clients for Socket.IO adapter
    const pubClient = this.redis.duplicate();
    const subClient = this.redis.duplicate();

    // Set up Redis adapter for horizontal scaling
    server.adapter(createAdapter(pubClient, subClient));

    // Set up authentication middleware
    const authMiddleware = new WsAuthMiddleware(this.configService);
    server.use((socket, next) => authMiddleware.use(socket, next));

    this.logger.log('WebSocket gateway initialized with Redis adapter');
  }

  /**
   * Handle new WebSocket connection
   */
  async handleConnection(client: Socket) {
    try {
      const user = client.data.user;

      if (!user) {
        this.logger.warn(`Connection rejected: No user data found`);
        client.disconnect();
        return;
      }

      this.logger.log(`Client connected: ${client.id} (User: ${user.id}, Tenant: ${user.tenantId})`);

      // Join user-specific and tenant-wide rooms
      await this.roomService.joinUserRoom(client, user.id);
      await this.roomService.joinTenantRoom(client, user.tenantId);

      // Mark user as online
      await this.presenceService.setOnline(user.id, user.tenantId, client.id);

      // Broadcast presence update to tenant
      const presenceEvent: PresenceEventDto = {
        userId: user.id,
        status: PresenceStatus.ONLINE,
        lastSeen: new Date().toISOString(),
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
      };

      this.server.to(`tenant:${user.tenantId}`).emit('presence:online', presenceEvent);

      // Send connection acknowledgment
      client.emit('connection:acknowledged', {
        userId: user.id,
        tenantId: user.tenantId,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      this.logger.error(`Error handling connection: ${error.message}`, error.stack);
      client.disconnect();
    }
  }

  /**
   * Handle WebSocket disconnection
   */
  async handleDisconnect(client: Socket) {
    try {
      const user = client.data.user;

      if (!user) {
        return;
      }

      this.logger.log(`Client disconnected: ${client.id} (User: ${user.id})`);

      // Mark user as offline
      await this.presenceService.setOffline(user.id);

      // Broadcast presence update to tenant
      const presenceEvent: PresenceEventDto = {
        userId: user.id,
        status: PresenceStatus.OFFLINE,
        lastSeen: new Date().toISOString(),
      };

      this.server.to(`tenant:${user.tenantId}`).emit('presence:offline', presenceEvent);

      // Leave all rooms
      await this.roomService.leaveAllRooms(client);
    } catch (error) {
      this.logger.error(`Error handling disconnection: ${error.message}`, error.stack);
    }
  }

  /**
   * Handle heartbeat/ping to keep connection alive
   */
  @SubscribeMessage('heartbeat')
  async handleHeartbeat(@ConnectedSocket() client: Socket) {
    const user = client.data.user;
    if (user) {
      await this.presenceService.refreshPresence(user.id);
      return { status: 'ok', timestamp: new Date().toISOString() };
    }
  }

  /**
   * Handle status update (online, away, busy)
   */
  @SubscribeMessage('presence:update-status')
  async handleStatusUpdate(
    @MessageBody() data: { status: PresenceStatus },
    @ConnectedSocket() client: Socket,
  ) {
    const user = client.data.user;
    if (!user) {
      return { error: 'Unauthorized' };
    }

    await this.presenceService.updateStatus(user.id, data.status);

    // Broadcast status update to tenant
    const presenceEvent: PresenceEventDto = {
      userId: user.id,
      status: data.status,
      lastSeen: new Date().toISOString(),
    };

    this.server.to(`tenant:${user.tenantId}`).emit('presence:status', presenceEvent);

    return { status: 'ok' };
  }

  /**
   * Subscribe to project updates
   */
  @SubscribeMessage('project:subscribe')
  async handleProjectSubscribe(
    @MessageBody() data: { projectId: string },
    @ConnectedSocket() client: Socket,
  ) {
    const user = client.data.user;
    if (!user) {
      return { error: 'Unauthorized' };
    }

    await this.roomService.joinProjectRoom(client, data.projectId);
    return { status: 'subscribed', projectId: data.projectId };
  }

  /**
   * Unsubscribe from project updates
   */
  @SubscribeMessage('project:unsubscribe')
  async handleProjectUnsubscribe(
    @MessageBody() data: { projectId: string },
    @ConnectedSocket() client: Socket,
  ) {
    await this.roomService.leaveProjectRoom(client, data.projectId);
    return { status: 'unsubscribed', projectId: data.projectId };
  }

  /**
   * Subscribe to task updates
   */
  @SubscribeMessage('task:subscribe')
  async handleTaskSubscribe(
    @MessageBody() data: { taskId: string },
    @ConnectedSocket() client: Socket,
  ) {
    const user = client.data.user;
    if (!user) {
      return { error: 'Unauthorized' };
    }

    await this.roomService.joinTaskRoom(client, data.taskId);
    return { status: 'subscribed', taskId: data.taskId };
  }

  /**
   * Unsubscribe from task updates
   */
  @SubscribeMessage('task:unsubscribe')
  async handleTaskUnsubscribe(
    @MessageBody() data: { taskId: string },
    @ConnectedSocket() client: Socket,
  ) {
    await this.roomService.leaveTaskRoom(client, data.taskId);
    return { status: 'unsubscribed', taskId: data.taskId };
  }

  /**
   * Subscribe to chat room
   */
  @SubscribeMessage('chat:subscribe')
  async handleChatSubscribe(
    @MessageBody() data: { chatId: string },
    @ConnectedSocket() client: Socket,
  ) {
    const user = client.data.user;
    if (!user) {
      return { error: 'Unauthorized' };
    }

    await this.roomService.joinChatRoom(client, data.chatId);
    return { status: 'subscribed', chatId: data.chatId };
  }

  /**
   * Unsubscribe from chat room
   */
  @SubscribeMessage('chat:unsubscribe')
  async handleChatUnsubscribe(
    @MessageBody() data: { chatId: string },
    @ConnectedSocket() client: Socket,
  ) {
    await this.roomService.leaveChatRoom(client, data.chatId);
    return { status: 'unsubscribed', chatId: data.chatId };
  }

  /**
   * Get online users for tenant
   */
  @SubscribeMessage('presence:get-online-users')
  async handleGetOnlineUsers(@ConnectedSocket() client: Socket) {
    const user = client.data.user;
    if (!user) {
      return { error: 'Unauthorized' };
    }

    const onlineUsers = await this.presenceService.getOnlineUsers(user.tenantId);
    return { onlineUsers };
  }

  /**
   * Emit event to user's room
   */
  emitToUser(userId: string, event: string, data: any) {
    this.server.to(`user:${userId}`).emit(event, data);
  }

  /**
   * Emit event to tenant's room
   */
  emitToTenant(tenantId: string, event: string, data: any) {
    this.server.to(`tenant:${tenantId}`).emit(event, data);
  }

  /**
   * Emit event to project's room
   */
  emitToProject(projectId: string, event: string, data: any) {
    this.server.to(`project:${projectId}`).emit(event, data);
  }

  /**
   * Emit event to task's room
   */
  emitToTask(taskId: string, event: string, data: any) {
    this.server.to(`task:${taskId}`).emit(event, data);
  }

  /**
   * Emit event to chat's room
   */
  emitToChat(chatId: string, event: string, data: any) {
    this.server.to(`chat:${chatId}`).emit(event, data);
  }
}
