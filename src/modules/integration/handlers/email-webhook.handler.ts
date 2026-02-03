import { Injectable, Inject, forwardRef, Logger } from '@nestjs/common';
import { EmailService } from '../../email/email.service';
import { ReminderService } from '../../reminder/reminder.service';
import { NotificationService } from '../../notification/notification.service';
import { AppWebSocketGateway } from '../../websocket/websocket.gateway';
import { NotificationType } from '../../notification/enums/notification-type.enum';

/**
 * Email Webhook Handler
 * Processes Microsoft Graph webhook notifications for new emails
 * Handles reminder auto-completion when replies are received
 */
@Injectable()
export class EmailWebhookHandler {
  private readonly logger = new Logger(EmailWebhookHandler.name);

  constructor(
    @Inject(forwardRef(() => EmailService))
    private emailService: EmailService,
    @Inject(forwardRef(() => ReminderService))
    private reminderService: ReminderService,
    private notificationService: NotificationService,
    private wsGateway: AppWebSocketGateway,
  ) {}

  /**
   * Handle new email notification from Microsoft Graph
   * Checks for pending reminders and auto-completes if reply received
   */
  async handleNewEmail(messageId: string, userId: string, tenantId: string): Promise<void> {
    try {
      this.logger.log(
        `[EmailWebhook] Processing new email: messageId=${messageId}, userId=${userId}, tenantId=${tenantId}`,
      );

      // 1. Fetch the new message details
      this.logger.debug(`[EmailWebhook] Fetching message details for ${messageId}`);
      const message = await this.emailService.getMessage(userId, messageId);
      this.logger.debug(
        `[EmailWebhook] Message fetched: subject="${message.subject}", conversationId=${message.conversationId}`,
      );

      // 2. Check if this is a reply to a tracked conversation or message
      this.logger.debug(`[EmailWebhook] Checking for pending reminders on conversation ${message.conversationId}`);
      const pendingReminders = await this.reminderService.findPendingByTarget(userId, message.conversationId);

      if (pendingReminders.length === 0) {
        this.logger.log(`[EmailWebhook] No pending reminders for conversation ${message.conversationId}`);
        // Still create notification and emit WebSocket event for new email
      } else {
        this.logger.log(`[EmailWebhook] Found ${pendingReminders.length} pending reminder(s) for conversation`);

        // 3. If reminders found, check and auto-skip them
        for (const reminder of pendingReminders) {
          this.logger.debug(`[EmailWebhook] Checking reminder ${reminder.id} for auto-skip`);
          const { hasReply, replyInfo } = await this.reminderService.checkForRepliesAndAutoSkip(reminder);

          if (hasReply) {
            const replyFrom = replyInfo?.from || 'recipient';
            this.logger.log(`[EmailWebhook] ✓ Reminder ${reminder.id} auto-skipped - reply received from ${replyFrom}`);
          } else {
            this.logger.debug(`[EmailWebhook] Reminder ${reminder.id} still pending - no reply detected`);
          }
        }
      }

      // 4. Create real-time notification for user
      this.logger.debug(`[EmailWebhook] Creating EMAIL_NEW notification`);
      await this.notificationService.createInternal(tenantId, {
        userId,
        type: NotificationType.EMAIL_NEW,
        payload: {
          messageId: message.id,
          conversationId: message.conversationId,
          from: message.from,
          subject: message.subject,
          bodyPreview: message.bodyPreview,
          isRead: message.isRead,
          receivedDateTime: message.receivedDateTime,
        },
      });

      // 5. Emit WebSocket event for real-time update
      try {
        this.logger.log(`[WebSocket] Emitting email:new to user:${userId}`);
        this.wsGateway.emitToUser(userId, 'email:new', {
          messageId: message.id,
          conversationId: message.conversationId,
          from: message.from,
          subject: message.subject,
          bodyPreview: message.bodyPreview,
          isRead: message.isRead,
          receivedDateTime: message.receivedDateTime,
          hasAttachments: message.hasAttachments,
        });
        this.logger.log(`[WebSocket] Successfully emitted email:new`);
      } catch (error) {
        this.logger.error(`[WebSocket] Failed to emit email:new: ${error.message}`);
      }
    } catch (error) {
      this.logger.error(`Failed to handle email webhook for message ${messageId}`, error);
    }
  }
}
