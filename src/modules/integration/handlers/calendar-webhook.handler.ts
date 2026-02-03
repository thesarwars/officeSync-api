import { Injectable, Inject, forwardRef } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { CalendarService } from '../../calendar/calendar.service';

/**
 * Calendar Webhook Handler
 * Processes Microsoft Graph webhook notifications for calendar events
 */
@Injectable()
export class CalendarWebhookHandler {
  constructor(
    @Inject(forwardRef(() => CalendarService))
    private calendarService: CalendarService,
    private logger: Logger,
  ) {}

  /**
   * Handle calendar event notification from Microsoft Graph
   */
  async handleCalendarEvent(eventId: string, userId: string, tenantId: string): Promise<void> {
    try {
      this.logger.log(`Processing calendar webhook: eventId=${eventId}, userId=${userId}`);

      // 1. Fetch event details
      const event = await this.calendarService.getEvent(userId, eventId);

      this.logger.log(`Calendar event processed: ${event.subject}`);

      // 2. TODO: Create notification
      // await this.notificationService.create({
      //   userId,
      //   tenantId,
      //   type: 'calendar_event_updated',
      //   payload: {
      //     eventId: event.id,
      //     subject: event.subject,
      //     start: event.start,
      //     end: event.end,
      //   },
      // });

      // 3. TODO: Emit WebSocket event when implemented
      // this.websocketGateway.sendToUser(userId, 'calendar:updated', event);
    } catch (error) {
      this.logger.error(`Failed to handle calendar webhook for event ${eventId}`, error);
    }
  }
}
