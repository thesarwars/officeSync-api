import { SubscribeMessage, MessageBody, ConnectedSocket } from '@nestjs/websockets';
import { Injectable, Logger, Inject, forwardRef, OnModuleInit } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import Redis from 'ioredis';
import { REDIS_CONNECTION } from '../../core/queue/queue.module';
import { ChatService } from './chat.service';
import { SendMessageDto } from './dto/send-message.dto';
import { MessageResponseDto } from './dto/message-response.dto';
import { TypingEventDto } from './dto/typing-event.dto';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import { PresenceService } from '../websocket/services/presence.service';
import { NotificationService } from '../notification/notification.service';
import { NotificationType } from '../notification/enums/notification-type.enum';

/**
 * Chat Gateway Handler
 * Handles real-time WebSocket events for chat messaging
 * Uses the main AppWebSocketGateway server instance (not a separate gateway)
 */
@Injectable()
export class ChatGateway implements OnModuleInit {
  private readonly logger = new Logger(ChatGateway.name);
  private readonly TYPING_KEY_PREFIX = 'typing:';
  private readonly TYPING_TTL = 3; // 3 seconds

  // Track which chats are currently open for each socket
  // Map<socketId, Set<chatId>>
  private readonly activeChatWindows: Map<string, Set<string>> = new Map();

  private server: Server;

  constructor(
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    @Inject(forwardRef(() => AppWebSocketGateway))
    private readonly wsGateway: AppWebSocketGateway,
    private readonly chatService: ChatService,
    private readonly presenceService: PresenceService,
    private readonly notificationService: NotificationService,
  ) {}

  /**
   * Initialize chat gateway and register message handlers on the main WebSocket server
   */
  onModuleInit() {
    // Get reference to the main WebSocket server
    this.server = this.wsGateway.server;

    // Register all chat-related event handlers
    this.server.on('connection', (client: Socket) => {
      this.registerChatHandlers(client);
    });

    this.logger.log('ChatGateway initialized with AppWebSocketGateway server');
  }

  /**
   * Register chat event handlers for a connected socket
   */
  private registerChatHandlers(client: Socket) {
    // Subscribe to chat
    client.on('chat:subscribe', async (data: { chatId: string }, callback) => {
      const result = await this.handleChatSubscribe(data, client);
      if (callback) callback(result);
    });

    // Unsubscribe from chat
    client.on('chat:unsubscribe', async (data: { chatId: string }, callback) => {
      const result = await this.handleChatUnsubscribe(data, client);
      if (callback) callback(result);
    });

    // Send message
    client.on('chat:message', async (data: { chatId: string; message: SendMessageDto }, callback) => {
      const result = await this.handleChatMessage(data, client);
      if (callback) callback(result);
    });

    // Typing indicators
    client.on('chat:typing:start', async (data: { chatId: string }, callback) => {
      const result = await this.handleTypingStart(data, client);
      if (callback) callback(result);
    });

    client.on('chat:typing:stop', async (data: { chatId: string }, callback) => {
      const result = await this.handleTypingStop(data, client);
      if (callback) callback(result);
    });

    // Delivery and read receipts
    client.on('chat:delivered', async (data: { chatId: string; messageId: string }, callback) => {
      const result = await this.handleMessageDelivered(data, client);
      if (callback) callback(result);
    });

    client.on('chat:read', async (data: { chatId: string; messageId: string }, callback) => {
      const result = await this.handleMessageRead(data, client);
      if (callback) callback(result);
    });

    // Chat window tracking
    client.on('chat:window:open', async (data: { chatId: string }, callback) => {
      const result = await this.handleChatWindowOpen(data, client);
      if (callback) callback(result);
    });

    client.on('chat:window:close', async (data: { chatId: string }, callback) => {
      const result = await this.handleChatWindowClose(data, client);
      if (callback) callback(result);
    });
  }

  /**
   * Subscribe to a chat room
   * Client joins the Socket.IO room for real-time updates
   */
  private async handleChatSubscribe(
    @MessageBody() data: { chatId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{ status: string; chatId?: string; error?: string }> {
    try {
      const user = client.data.user;
      if (!user) {
        this.logger.error(`chat:subscribe - Unauthorized: No user data on socket ${client.id}`);
        return { status: 'error', error: 'Unauthorized' };
      }

      const { chatId } = data;
      if (!chatId) {
        this.logger.error(`chat:subscribe - No chatId provided by user ${user.id}`);
        return { status: 'error', error: 'chatId is required' };
      }

      this.logger.log(`chat:subscribe request from user ${user.id} (${user.displayName}) for chat ${chatId}`);
      this.logger.debug(`Socket ID: ${client.id}`);

      // Verify user is participant
      const isParticipant = await this.chatService.verifyParticipant(chatId, user.id, user.tenantId);
      if (!isParticipant) {
        this.logger.error(`User ${user.id} is not a participant of chat ${chatId}`);
        return { status: 'error', error: 'Not a participant of this chat' };
      }

      // Join Socket.IO room
      await client.join(`chat:${chatId}`);

      // Verify the socket is in the room
      const room = this.server.sockets.adapter.rooms.get(`chat:${chatId}`);
      const socketsInRoom = room ? Array.from(room) : [];
      this.logger.log(`User ${user.id} (${user.displayName}) subscribed to chat ${chatId}`);
      this.logger.log(`Room chat:${chatId} now has ${socketsInRoom.length} socket(s): ${socketsInRoom.join(', ')}`);

      return { status: 'subscribed', chatId };
    } catch (error) {
      this.logger.error(`Error subscribing to chat: ${error.message}`, error.stack);
      return { status: 'error', error: 'Failed to subscribe to chat' };
    }
  }

  /**
   * Unsubscribe from a chat room
   */
  private async handleChatUnsubscribe(
    @MessageBody() data: { chatId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{ status: string; chatId?: string; error?: string }> {
    try {
      const { chatId } = data;
      if (!chatId) {
        return { status: 'error', error: 'chatId is required' };
      }

      await client.leave(`chat:${chatId}`);
      this.logger.log(`User ${client.data.user?.id} unsubscribed from chat ${chatId}`);

      return { status: 'unsubscribed', chatId };
    } catch (error) {
      this.logger.error(`Error unsubscribing from chat: ${error.message}`, error.stack);
      return { status: 'error', error: 'Failed to unsubscribe from chat' };
    }
  }

  /**
   * Send a message via WebSocket
   * Persists message, broadcasts to room, notifies offline users
   */
  private async handleChatMessage(
    @MessageBody() data: { chatId: string; message: SendMessageDto },
    @ConnectedSocket() client: Socket,
  ): Promise<{ status: string; message?: MessageResponseDto; error?: string }> {
    try {
      const user = client.data.user;
      if (!user) {
        this.logger.error(`chat:message - Unauthorized: No user data found on socket ${client.id}`);
        return { status: 'error', error: 'Unauthorized' };
      }

      const { chatId, message: messageDto } = data;
      if (!chatId || !messageDto) {
        this.logger.error(`chat:message - Missing data from user ${user.id}`);
        return { status: 'error', error: 'chatId and message are required' };
      }

      this.logger.log(`chat:message received from user ${user.id} (${user.displayName}) in chat ${chatId}`);
      this.logger.debug(`Socket ID: ${client.id}`);
      this.logger.debug(`Message content: "${(messageDto.body || '').substring(0, 50)}..."`);

      // Send message via service
      const savedMessage = await this.chatService.sendMessage(chatId, user.id, user.tenantId, messageDto);
      this.logger.log(`Message saved with ID: ${savedMessage.id}`);

      // Get all sockets in the room before broadcasting
      const room = this.server.sockets.adapter.rooms.get(`chat:${chatId}`);
      const socketsInRoom = room ? Array.from(room) : [];
      this.logger.log(`Broadcasting 'chat:message:new' to chat:${chatId} room (${socketsInRoom.length} sockets)`);
      this.logger.debug(`Sockets in room: ${socketsInRoom.join(', ')}`);

      // Broadcast to all participants in the room
      this.wsGateway.emitToChat(chatId, 'chat:message:new', savedMessage);
      this.logger.log(`Broadcast complete for chat:message:new`);

      // Get chat participants to find users who need notifications
      const chat = await this.chatService.getChatById(chatId, user.id, user.tenantId);
      const participantIds = chat.participants.map((p) => p.id);

      // Find participants who need notifications (offline OR don't have chat window open)
      const participantsToNotify: string[] = [];
      for (const participantId of participantIds) {
        if (participantId === user.id) {
          continue; // Skip sender
        }

        // Check if user is online
        const isOnline = await this.presenceService.isUserOnline(participantId);

        if (!isOnline) {
          // User is offline, send notification
          participantsToNotify.push(participantId);
        } else {
          // User is online, check if they have chat window open
          const hasWindowOpen = this.hasUserChatWindowOpen(participantId, chatId);
          if (!hasWindowOpen) {
            // User is online but doesn't have this chat window open, send notification
            participantsToNotify.push(participantId);
          }
          // If hasWindowOpen is true, skip notification (they'll see it via WebSocket)
        }
      }

      // Send notifications to users who need them
      if (participantsToNotify.length > 0) {
        await this.notifyOfflineUsers(participantsToNotify, chat, savedMessage, user.tenantId);
      }

      this.logger.log(`Message sent in chat ${chatId} by user ${user.id}`);

      return { status: 'ok', message: savedMessage };
    } catch (error) {
      this.logger.error(`Error sending message: ${error.message}`, error.stack);
      return { status: 'error', error: error.message || 'Failed to send message' };
    }
  }

  /**
   * Handle typing start event
   * Uses Redis for debouncing and broadcasts to room
   */
  private async handleTypingStart(
    @MessageBody() data: { chatId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{ status: string; error?: string }> {
    try {
      const user = client.data.user;
      if (!user) {
        this.logger.error(`chat:typing:start - Unauthorized: socket ${client.id}`);
        return { status: 'error', error: 'Unauthorized' };
      }

      const { chatId } = data;
      if (!chatId) {
        return { status: 'error', error: 'chatId is required' };
      }

      // Verify participant
      const isParticipant = await this.chatService.verifyParticipant(chatId, user.id, user.tenantId);
      if (!isParticipant) {
        return { status: 'error', error: 'Not a participant of this chat' };
      }

      this.logger.log(`chat:typing:start from ${user.displayName} in chat ${chatId}`);

      // Set typing indicator in Redis with TTL
      const key = `${this.TYPING_KEY_PREFIX}${chatId}:${user.id}`;
      await this.redis.setex(key, this.TYPING_TTL, '1');

      // Broadcast typing event to room (exclude sender)
      const typingEvent: TypingEventDto = {
        chatId,
        userId: user.id,
        displayName: user.displayName,
        isTyping: true,
      };

      const room = this.server.sockets.adapter.rooms.get(`chat:${chatId}`);
      const socketsInRoom = room ? room.size - 1 : 0; // -1 to exclude sender
      this.logger.log(`Broadcasting to ${socketsInRoom} other socket(s) in chat:${chatId}`);

      client.to(`chat:${chatId}`).emit('chat:typing', typingEvent);

      return { status: 'ok' };
    } catch (error) {
      this.logger.error(`Error handling typing start: ${error.message}`, error.stack);
      return { status: 'error', error: 'Failed to broadcast typing indicator' };
    }
  }

  /**
   * Handle typing stop event
   */
  private async handleTypingStop(
    @MessageBody() data: { chatId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{ status: string; error?: string }> {
    try {
      const user = client.data.user;
      if (!user) {
        return { status: 'error', error: 'Unauthorized' };
      }

      const { chatId } = data;
      if (!chatId) {
        return { status: 'error', error: 'chatId is required' };
      }

      // Remove typing indicator from Redis
      const key = `${this.TYPING_KEY_PREFIX}${chatId}:${user.id}`;
      await this.redis.del(key);

      // Broadcast typing stopped event
      const typingEvent: TypingEventDto = {
        chatId,
        userId: user.id,
        displayName: user.displayName,
        isTyping: false,
      };

      client.to(`chat:${chatId}`).emit('chat:typing', typingEvent);

      return { status: 'ok' };
    } catch (error) {
      this.logger.error(`Error handling typing stop: ${error.message}`, error.stack);
      return { status: 'error', error: 'Failed to broadcast typing stop' };
    }
  }

  /**
   * Mark message as delivered
   * Called by frontend when 'chat:message:new' event is received
   */
  private async handleMessageDelivered(
    @MessageBody() data: { chatId: string; messageId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{ status: string; error?: string }> {
    try {
      const user = client.data.user;
      if (!user) {
        return { status: 'error', error: 'Unauthorized' };
      }

      const { chatId, messageId } = data;
      if (!chatId || !messageId) {
        return { status: 'error', error: 'chatId and messageId are required' };
      }

      this.logger.log(`Delivery receipt from ${user.displayName} for message ${messageId}`);

      // Mark as delivered
      await this.chatService.markAsDelivered(messageId, user.id, user.tenantId);

      // Broadcast delivery receipt to room
      this.wsGateway.emitToChat(chatId, 'chat:delivery-receipt', {
        messageId,
        userId: user.id,
        deliveredAt: new Date().toISOString(),
      });

      return { status: 'ok' };
    } catch (error) {
      this.logger.error(`Error marking message as delivered: ${error.message}`, error.stack);
      return { status: 'error', error: 'Failed to mark message as delivered' };
    }
  }

  /**
   * Mark message as read
   * Must be explicitly called by frontend when user actually views the message
   */
  private async handleMessageRead(
    @MessageBody() data: { chatId: string; messageId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{ status: string; error?: string }> {
    try {
      const user = client.data.user;
      if (!user) {
        return { status: 'error', error: 'Unauthorized' };
      }

      const { chatId, messageId } = data;
      if (!chatId || !messageId) {
        return { status: 'error', error: 'chatId and messageId are required' };
      }

      this.logger.log(`Read receipt from ${user.displayName} for message ${messageId}`);

      // Mark as read
      await this.chatService.markAsRead(messageId, user.id, user.tenantId);

      // Broadcast read receipt to room
      this.wsGateway.emitToChat(chatId, 'chat:read-receipt', {
        messageId,
        userId: user.id,
        readAt: new Date().toISOString(),
      });

      return { status: 'ok' };
    } catch (error) {
      this.logger.error(`Error marking message as read: ${error.message}`, error.stack);
      return { status: 'error', error: 'Failed to mark message as read' };
    }
  }

  /**
   * Handle chat window open event
   * Tracks that user has this chat open to skip notifications
   */
  private async handleChatWindowOpen(
    @MessageBody() data: { chatId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{ status: string; error?: string }> {
    try {
      const { chatId } = data;
      if (!chatId) {
        return { status: 'error', error: 'chatId is required' };
      }

      const socketId = client.id;
      if (!this.activeChatWindows.has(socketId)) {
        this.activeChatWindows.set(socketId, new Set());
      }

      this.activeChatWindows.get(socketId)!.add(chatId);
      this.logger.log(`User ${client.data.user?.id} opened chat window ${chatId}`);

      return { status: 'ok' };
    } catch (error) {
      this.logger.error(`Error handling chat window open: ${error.message}`, error.stack);
      return { status: 'error', error: 'Failed to track chat window' };
    }
  }

  /**
   * Handle chat window close event
   * Removes tracking so notifications can resume
   */
  private async handleChatWindowClose(
    @MessageBody() data: { chatId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{ status: string; error?: string }> {
    try {
      const { chatId } = data;
      if (!chatId) {
        return { status: 'error', error: 'chatId is required' };
      }

      const socketId = client.id;
      const chatWindows = this.activeChatWindows.get(socketId);
      if (chatWindows) {
        chatWindows.delete(chatId);
        if (chatWindows.size === 0) {
          this.activeChatWindows.delete(socketId);
        }
      }

      this.logger.log(`User ${client.data.user?.id} closed chat window ${chatId}`);

      return { status: 'ok' };
    } catch (error) {
      this.logger.error(`Error handling chat window close: ${error.message}`, error.stack);
      return { status: 'error', error: 'Failed to track chat window' };
    }
  }

  /**
   * Check if a user has a specific chat window open
   */
  private hasUserChatWindowOpen(userId: string, chatId: string): boolean {
    // Find all sockets for this user
    const sockets = Array.from(this.server.sockets.sockets.values()).filter(
      (socket) => socket.data.user?.id === userId,
    );

    // Check if any of the user's sockets have this chat window open
    for (const socket of sockets) {
      const chatWindows = this.activeChatWindows.get(socket.id);
      if (chatWindows && chatWindows.has(chatId)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Find offline participants (not in presence cache)
   */
  private async findOfflineParticipants(participantIds: string[], excludeUserId: string): Promise<string[]> {
    const offlineUsers: string[] = [];

    for (const userId of participantIds) {
      if (userId === excludeUserId) {
        continue; // Skip sender
      }

      const isOnline = await this.presenceService.isUserOnline(userId);
      if (!isOnline) {
        offlineUsers.push(userId);
      }
    }

    return offlineUsers;
  }

  /**
   * Send notifications to offline users
   */
  private async notifyOfflineUsers(
    userIds: string[],
    chat: any,
    message: MessageResponseDto,
    tenantId: string,
  ): Promise<void> {
    try {
      // Get sender info for notification
      const senderName = message.sender.displayName;

      // Create message preview (first 50 chars)
      const preview = message.body.length > 50 ? message.body.substring(0, 50) + '...' : message.body;

      // Get chat name for notification
      const chatName = chat.type === 'direct' ? senderName : chat.name || 'Group Chat';

      // Create notifications for each offline user
      for (const userId of userIds) {
        await this.notificationService.createInternal(tenantId, {
          userId,
          type: NotificationType.CHAT_MESSAGE,
          payload: {
            chatId: chat.id,
            chatName,
            messageId: message.id,
            senderId: message.senderId,
            senderName,
            preview,
            timestamp: message.createdAt,
          },
        });
      }

      this.logger.log(`Sent notifications to ${userIds.length} offline users`);
    } catch (error) {
      this.logger.error(`Error notifying offline users: ${error.message}`, error.stack);
    }
  }

  /**
   * Broadcast message update (edit) to room
   */
  async broadcastMessageUpdate(chatId: string, message: MessageResponseDto): Promise<void> {
    this.wsGateway.emitToChat(chatId, 'chat:message:updated', message);
  }

  /**
   * Broadcast message deletion to room
   */
  async broadcastMessageDelete(chatId: string, messageId: string): Promise<void> {
    this.wsGateway.emitToChat(chatId, 'chat:message:deleted', { messageId });
  }

  /**
   * Broadcast participant joined event
   */
  async broadcastParticipantJoined(chatId: string, userId: string, userName: string): Promise<void> {
    this.wsGateway.emitToChat(chatId, 'chat:participant-joined', {
      chatId,
      userId,
      userName,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Broadcast participant left event
   */
  async broadcastParticipantLeft(chatId: string, userId: string, userName: string): Promise<void> {
    this.wsGateway.emitToChat(chatId, 'chat:participant-left', {
      chatId,
      userId,
      userName,
      timestamp: new Date().toISOString(),
    });
  }
}
