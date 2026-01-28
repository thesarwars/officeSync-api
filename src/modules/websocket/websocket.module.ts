import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { AppWebSocketGateway } from './websocket.gateway';
import { PresenceService } from './services/presence.service';
import { RoomService } from './services/room.service';
import { QueueModule } from '../../core/queue/queue.module';
import { DatabaseModule } from '../../core/db/database.module';
import { UserModule } from '../user/user.module';

/**
 * WebSocket Module
 * Provides real-time communication infrastructure via Socket.IO
 * Exports gateway and services for use by other modules
 */
@Module({
  imports: [
    ConfigModule,
    ScheduleModule.forRoot(),
    QueueModule,
    DatabaseModule,
    forwardRef(() => UserModule),
  ],
  providers: [AppWebSocketGateway, PresenceService, RoomService],
  exports: [AppWebSocketGateway, PresenceService, RoomService],
})
export class WebSocketModule {}
