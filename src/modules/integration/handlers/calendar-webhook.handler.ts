import { Injectable, Inject, forwardRef, Logger } from '@nestjs/common';
import { CalendarService } from '../../calendar/calendar.service';
import { NotificationService } from '../../notification/notification.service';
import { AppWebSocketGateway } from '../../websocket/websocket.gateway';
import { NotificationType } from '../../notification/enums/notification-type.enum';

/**
 * Calendar Webhook Handler
 * Processes Microsoft Graph webhook notifications for calendar events
 */
@Injectable()
export class CalendarWebhookHandler {
  private readonly logger = new Logger(CalendarWebhookHandler.name);

  constructor(
    @Inject(forwardRef(() => CalendarService))
    private calendarService: CalendarService,
    private notificationService: NotificationService,
    private wsGateway: AppWebSocketGateway,
  ) {}

  /**
   * Handle calendar event notification from Microsoft Graph
   */
  async handleCalendarEvent(eventId: string, userId: string, tenantId: string): Promise<void> {
    try {
      this.logger.log(`[CalendarWebhook] Processing event: eventId=${eventId}, userId=${userId}, tenantId=${tenantId}`);

      // 1. Fetch event details from Graph API
      this.logger.debug(`[CalendarWebhook] Fetching event details for ${eventId}`);
      const event = await this.calendarService.getEvent(userId, eventId);
      this.logger.debug(`[CalendarWebhook] Event fetched: subject="${event.subject}"`);

      // 2. Create real-time notification for user
      this.logger.debug(`[CalendarWebhook] Creating CALENDAR_EVENT_UPDATED notification`);
      await this.notificationService.createInternal(tenantId, {
        userId,
        type: NotificationType.CALENDAR_EVENT_UPDATED,
        payload: {
          eventId: event.id,
          subject: event.subject,
          start: event.start,
          end: event.end,
          location: event.location,
          isAllDay: event.isAllDay,
          isCancelled: event.isCancelled,
          isOnlineMeeting: event.isOnlineMeeting,
          organizer: event.organizer,
          responseStatus: event.responseStatus,
        },
      });

      // 3. Emit WebSocket event for real-time UI update
      try {
        this.logger.log(`[WebSocket] Emitting calendar:updated to user:${userId}`);
        this.wsGateway.emitToUser(userId, 'calendar:updated', {
          eventId: event.id,
          subject: event.subject,
          start: event.start,
          end: event.end,
          location: event.location,
          isAllDay: event.isAllDay,
          isCancelled: event.isCancelled,
          isOnlineMeeting: event.isOnlineMeeting,
          organizer: event.organizer,
          responseStatus: event.responseStatus,
          webLink: event.webLink,
        });
        this.logger.log(`[WebSocket] Successfully emitted calendar:updated`);
      } catch (wsError: unknown) {
        const errMsg = wsError instanceof Error ? wsError.message : String(wsError);
        this.logger.error(`[WebSocket] Failed to emit calendar:updated: ${errMsg}`);
      }

      this.logger.log(`[CalendarWebhook] Successfully processed event: ${event.subject}`);
    } catch (error: unknown) {
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`Failed to handle calendar webhook for event ${eventId}`, stack);
    }
  }
}
