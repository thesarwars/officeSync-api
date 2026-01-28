import { Module, forwardRef } from '@nestjs/common';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { DatabaseModule } from '../../core/db/database.module';
import { WebSocketModule } from '../websocket/websocket.module';
import { UserModule } from '../user/user.module';

/**
 * Notification Module
 * Manages user notifications with real-time WebSocket delivery
 */
@Module({
  imports: [DatabaseModule, forwardRef(() => WebSocketModule), forwardRef(() => UserModule)],
  controllers: [NotificationController],
  providers: [NotificationService],
  exports: [NotificationService],
})
export class NotificationModule {}
