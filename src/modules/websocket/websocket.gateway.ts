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
import { GuestAccessService } from '../guest/guest-access.service';
import { GuestScopeResolver } from '../guest/guest-scope-resolver.service';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';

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
  path: process.env.WS_PATH || '/ws.io',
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
    private readonly guestAccess: GuestAccessService,
    private readonly guestScopeResolver: GuestScopeResolver,
    private readonly workspaceMemberService: WorkspaceMemberService,
  ) {}

  /**
   * The socket's role in its active workspace, resolved LIVE from
   * workspace_members — not the JWT claim frozen at connect. This keeps the WS
   * path aligned with the HTTP guards (TenantGuard/RolesGuard/GuestScopeGuard),
   * which all read the live per-workspace role, so a member demoted to guest or
   * removed mid-session loses access on their next action rather than at token
   * expiry (up to 24h later). Null = no active membership.
   */
  private liveRole(user: { id: string; tenantId: string }) {
    return this.workspaceMemberService.getRole(user.id, user.tenantId);
  }

  /**
   * Whether the socket may access a project's realtime room. A non-member is
   * denied; a full member may; a guest only for a project in their (live)
   * guest_project_access set. Uses the live role + live grant so demotion and
   * revocation take effect immediately.
   */
  private async socketMayAccessProject(user: { id: string; tenantId: string }, projectId?: string) {
    const role = await this.liveRole(user);
    if (!role) return false; // removed / no longer an active member of this workspace
    if (role !== 'guest') return true;
    if (!projectId) return false;
    return this.guestAccess.canAccessProject(user.id, user.tenantId, projectId);
  }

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

      // Guests are project-scoped and must not receive workspace-wide presence /
      // broadcasts, so they do not join the tenant room and are not published as
      // present. They still join their user room and subscribe to granted
      // project/task rooms (scope-checked in the subscribe handlers). Role is
      // resolved LIVE from workspace_members, not the JWT claim, to match the
      // HTTP guards.
      const isGuest = (await this.liveRole(user)) === 'guest';

      // Join user-specific room; tenant-wide room only for non-guests.
      await this.roomService.joinUserRoom(client, user.id);
      if (!isGuest) {
        await this.roomService.joinTenantRoom(client, user.tenantId);
      }

      if (!isGuest) {
        // Mark user as online and broadcast presence to the workspace.
        await this.presenceService.setOnline(user.id, user.tenantId, client.id);

        const presenceEvent: PresenceEventDto = {
          userId: user.id,
          status: PresenceStatus.ONLINE,
          lastSeen: new Date().toISOString(),
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
        };

        this.server.to(`tenant:${user.tenantId}`).emit('presence:online', presenceEvent);
      }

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
  async handleStatusUpdate(@MessageBody() data: { status: PresenceStatus }, @ConnectedSocket() client: Socket) {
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
  async handleProjectSubscribe(@MessageBody() data: { projectId: string }, @ConnectedSocket() client: Socket) {
    const user = client.data.user;
    if (!user) {
      return { error: 'Unauthorized' };
    }

    // Live check: a removed member is denied, a guest is scoped to their grants.
    if (!(await this.socketMayAccessProject(user, data.projectId))) {
      return { error: 'Forbidden' };
    }

    await this.roomService.joinProjectRoom(client, data.projectId);
    return { status: 'subscribed', projectId: data.projectId };
  }

  /**
   * Unsubscribe from project updates
   */
  @SubscribeMessage('project:unsubscribe')
  async handleProjectUnsubscribe(@MessageBody() data: { projectId: string }, @ConnectedSocket() client: Socket) {
    await this.roomService.leaveProjectRoom(client, data.projectId);
    return { status: 'unsubscribed', projectId: data.projectId };
  }

  /**
   * Subscribe to task updates
   */
  @SubscribeMessage('task:subscribe')
  async handleTaskSubscribe(@MessageBody() data: { taskId: string }, @ConnectedSocket() client: Socket) {
    const user = client.data.user;
    if (!user) {
      return { error: 'Unauthorized' };
    }

    // Live role: a removed member is denied; a guest is scoped to the task's project.
    const role = await this.liveRole(user);
    if (!role) {
      return { error: 'Forbidden' };
    }
    if (role === 'guest') {
      const projectId = await this.guestScopeResolver.projectIdForTask(data.taskId, user.tenantId);
      if (!projectId || !(await this.guestAccess.canAccessProject(user.id, user.tenantId, projectId))) {
        return { error: 'Forbidden' };
      }
    }

    await this.roomService.joinTaskRoom(client, data.taskId);
    return { status: 'subscribed', taskId: data.taskId };
  }

  /**
   * Unsubscribe from task updates
   */
  @SubscribeMessage('task:unsubscribe')
  async handleTaskUnsubscribe(@MessageBody() data: { taskId: string }, @ConnectedSocket() client: Socket) {
    await this.roomService.leaveTaskRoom(client, data.taskId);
    return { status: 'unsubscribed', taskId: data.taskId };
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

    // Guests (or non-members) may not enumerate the workspace's online members.
    // Live role, not the frozen JWT claim.
    const role = await this.liveRole(user);
    if (role !== 'owner' && role !== 'admin' && role !== 'manager' && role !== 'member') {
      return { onlineUsers: [] };
    }

    const onlineUsers = await this.presenceService.getOnlineUsers(user.tenantId);
    return { onlineUsers };
  }

  /**
   * Emit event to user's room
   */
  emitToUser(userId: string, event: string, data: any) {
    const room = `user:${userId}`;
    const sockets = this.server.sockets.adapter.rooms.get(room);
    if (!sockets || sockets.size === 0) {
      this.logger.warn(`No active socket for user ${userId} — event "${event}" will not be delivered`);
    }
    this.server.to(room).emit(event, data);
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
