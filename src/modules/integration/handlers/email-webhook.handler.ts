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
   * Checks for pending follow-up reminders on the conversation and auto-skips them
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

      // 2. Check for pending follow-up reminders on this conversation
      // Uses the dedicated conversationId column on the reminders table
      this.logger.debug(
        `[EmailWebhook] Checking for pending follow-up reminders on conversation ${message.conversationId}`,
      );
      const pendingReminders = await this.reminderService.findPendingByConversationId(userId, message.conversationId);

      if (pendingReminders.length === 0) {
        this.logger.log(`[EmailWebhook] No pending follow-up reminders for conversation ${message.conversationId}`);
      } else {
        this.logger.log(
          `[EmailWebhook] Found ${pendingReminders.length} pending follow-up reminder(s) for conversation`,
        );

        // 3. Auto-skip each reminder — we already know a reply arrived (this IS the webhook for it)
        const replyFromEmail = message.from?.email || 'recipient';
        const replyFromName = message.from?.name || replyFromEmail;

        for (const reminder of pendingReminders as { id: string }[]) {
          const { id: reminderId } = reminder;
          try {
            await this.reminderService.autoSkipForReply(reminderId, replyFromName, message.subject);
            this.logger.log(`[EmailWebhook] ✓ Reminder ${reminderId} auto-skipped — reply from ${replyFromName}`);

            // Emit WebSocket event so frontend knows the reminder was skipped
            this.wsGateway.emitToUser(userId, 'reminder:skipped', {
              reminderId,
              reason: 'reply_received',
              replyFrom: replyFromName,
              replySubject: message.subject,
              conversationId: message.conversationId,
            });
          } catch (skipError: unknown) {
            const errMsg = skipError instanceof Error ? skipError.message : String(skipError);
            this.logger.error(`[EmailWebhook] Failed to auto-skip reminder ${reminderId}: ${errMsg}`);
          }
        }
      }

      // 4. Create real-time notification for user (silent: email:new WS event is emitted below)
      this.logger.debug(`[EmailWebhook] Creating EMAIL_NEW notification`);
      await this.notificationService.createInternal(
        tenantId,
        {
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
        },
        false, // Skip notification:new WS event — email:new is emitted below
      );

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
      } catch (wsError: unknown) {
        const errMsg = wsError instanceof Error ? wsError.message : String(wsError);
        this.logger.error(`[WebSocket] Failed to emit email:new: ${errMsg}`);
      }
    } catch (error: unknown) {
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`Failed to handle email webhook for message ${messageId}`, stack);
    }
  }
}
