import { Module, forwardRef } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { IntegrationController } from './integration.controller';
import { IntegrationService } from './integration.service';
import { DatabaseModule } from '../../core/db';
import { TokenModule } from '../token/token.module';
import { EmailWebhookHandler } from './handlers/email-webhook.handler';
import { CalendarWebhookHandler } from './handlers/calendar-webhook.handler';
import { SubscriptionRenewalService } from './jobs/subscription-renewal.service';
import { EmailModule } from '../email/email.module';
import { CalendarModule } from '../calendar/calendar.module';
import { ReminderModule } from '../reminder/reminder.module';
import { NotificationModule } from '../notification/notification.module';
import { WebSocketModule } from '../websocket/websocket.module';

/**
 * Integration Module
 * Handles Microsoft Graph integrations and webhook management
 */
@Module({
  imports: [
    ScheduleModule.forRoot(),
    DatabaseModule,
    TokenModule,
    forwardRef(() => EmailModule),
    forwardRef(() => CalendarModule),
    ReminderModule,
    NotificationModule,
    WebSocketModule,
  ],
  controllers: [IntegrationController],
  providers: [IntegrationService, EmailWebhookHandler, CalendarWebhookHandler, SubscriptionRenewalService],
  exports: [IntegrationService],
})
export class IntegrationModule {}
