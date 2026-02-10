import { Module, forwardRef } from '@nestjs/common';
import { ChatService } from './chat.service';
import { ChatController } from './chat.controller';
import { ChatGateway } from './chat.gateway';
import { DatabaseModule } from '../../core/db/database.module';
import { WebSocketModule } from '../websocket/websocket.module';
import { NotificationModule } from '../notification/notification.module';
import { QueueModule } from '../../core/queue/queue.module';

/**
 * Chat Module
 * Provides real-time chat and messaging functionality
 *
 * Features:
 * - Direct and group chats
 * - Real-time messaging via WebSocket
 * - Typing indicators
 * - Message delivery and read receipts
 * - File sharing support
 * - Offline user notifications
 * - Message pagination
 * - Message editing and deletion
 */
@Module({
  imports: [
    DatabaseModule,
    QueueModule, // For Redis connection
    forwardRef(() => WebSocketModule), // For AppWebSocketGateway and PresenceService
    forwardRef(() => NotificationModule), // For NotificationService
  ],
  controllers: [ChatController],
  providers: [ChatService, ChatGateway],
  exports: [ChatService, ChatGateway],
})
export class ChatModule {}
