import { Injectable, Logger } from '@nestjs/common';
import { Socket } from 'socket.io';

/**
 * Room Service
 * Manages Socket.IO room subscriptions for users, tenants, projects, and tasks
 */
@Injectable()
export class RoomService {
  private readonly logger = new Logger(RoomService.name);

  /**
   * Generate room name for a user
   */
  private getUserRoomName(userId: string): string {
    return `user:${userId}`;
  }

  /**
   * Generate room name for a tenant
   */
  private getTenantRoomName(tenantId: string): string {
    return `tenant:${tenantId}`;
  }

  /**
   * Generate room name for a project
   */
  private getProjectRoomName(projectId: string): string {
    return `project:${projectId}`;
  }

  /**
   * Generate room name for a task
   */
  private getTaskRoomName(taskId: string): string {
    return `task:${taskId}`;
  }

  /**
   * Generate room name for a chat
   */
  private getChatRoomName(chatId: string): string {
    return `chat:${chatId}`;
  }

  /**
   * Join user-specific room
   * Used for sending notifications, reminders, and private messages
   */
  async joinUserRoom(socket: Socket, userId: string): Promise<void> {
    const roomName = this.getUserRoomName(userId);
    await socket.join(roomName);
    this.logger.log(`Socket ${socket.id} joined user room: ${roomName}`);
  }

  /**
   * Join tenant-wide room
   * Used for broadcasting tenant-level events
   */
  async joinTenantRoom(socket: Socket, tenantId: string): Promise<void> {
    const roomName = this.getTenantRoomName(tenantId);
    await socket.join(roomName);
    this.logger.log(`Socket ${socket.id} joined tenant room: ${roomName}`);
  }

  /**
   * Join project-specific room
   * Used for project updates, comments, and activities
   */
  async joinProjectRoom(socket: Socket, projectId: string): Promise<void> {
    const roomName = this.getProjectRoomName(projectId);
    await socket.join(roomName);
    this.logger.log(`Socket ${socket.id} joined project room: ${roomName}`);
  }

  /**
   * Leave project room
   */
  async leaveProjectRoom(socket: Socket, projectId: string): Promise<void> {
    const roomName = this.getProjectRoomName(projectId);
    await socket.leave(roomName);
    this.logger.log(`Socket ${socket.id} left project room: ${roomName}`);
  }

  /**
   * Join task-specific room
   * Used for task updates, comments, and activities
   */
  async joinTaskRoom(socket: Socket, taskId: string): Promise<void> {
    const roomName = this.getTaskRoomName(taskId);
    await socket.join(roomName);
    this.logger.log(`Socket ${socket.id} joined task room: ${roomName}`);
  }

  /**
   * Leave task room
   */
  async leaveTaskRoom(socket: Socket, taskId: string): Promise<void> {
    const roomName = this.getTaskRoomName(taskId);
    await socket.leave(roomName);
    this.logger.log(`Socket ${socket.id} left task room: ${roomName}`);
  }

  /**
   * Join chat-specific room
   * Used for real-time chat messages and typing indicators
   */
  async joinChatRoom(socket: Socket, chatId: string): Promise<void> {
    const roomName = this.getChatRoomName(chatId);
    await socket.join(roomName);
    this.logger.log(`Socket ${socket.id} joined chat room: ${roomName}`);
  }

  /**
   * Leave chat room
   */
  async leaveChatRoom(socket: Socket, chatId: string): Promise<void> {
    const roomName = this.getChatRoomName(chatId);
    await socket.leave(roomName);
    this.logger.log(`Socket ${socket.id} left chat room: ${roomName}`);
  }

  /**
   * Leave all rooms except default rooms
   */
  async leaveAllRooms(socket: Socket): Promise<void> {
    const rooms = Array.from(socket.rooms);
    for (const room of rooms) {
      // Skip the default room (socket.id)
      if (room !== socket.id) {
        await socket.leave(room);
        this.logger.log(`Socket ${socket.id} left room: ${room}`);
      }
    }
  }

  /**
   * Get room name helpers (for use by gateway to emit events)
   */
  getRoomNames() {
    return {
      user: this.getUserRoomName.bind(this),
      tenant: this.getTenantRoomName.bind(this),
      project: this.getProjectRoomName.bind(this),
      task: this.getTaskRoomName.bind(this),
      chat: this.getChatRoomName.bind(this),
    };
  }
}
