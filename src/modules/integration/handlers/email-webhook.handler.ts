import { Injectable } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { EmailService } from '../../email/email.service';
import { ReminderService } from '../../reminder/reminder.service';

/**
 * Email Webhook Handler
 * Processes Microsoft Graph webhook notifications for new emails
 * Handles reminder auto-completion when replies are received
 */
@Injectable()
export class EmailWebhookHandler {
  constructor(
    private emailService: EmailService,
    private reminderService: ReminderService,
    private logger: Logger,
  ) {}

  /**
   * Handle new email notification from Microsoft Graph
   * Checks for pending reminders and auto-completes if reply received
   */
  async handleNewEmail(messageId: string, userId: string, tenantId: string): Promise<void> {
    try {
      this.logger.log(`Processing new email webhook: messageId=${messageId}, userId=${userId}`);

      // 1. Fetch the new message details
      const message = await this.emailService.getMessage(userId, messageId);

      // 2. Check if this is a reply to a tracked conversation or message
      const pendingReminders = await this.reminderService.findPendingByTarget(userId, message.conversationId);

      if (pendingReminders.length === 0) {
        this.logger.log(`No pending reminders for conversation ${message.conversationId}`);
        return;
      }

      this.logger.log(`Found ${pendingReminders.length} pending reminders for conversation`);

      // 3. If reminders found, check and update them
      for (const reminder of pendingReminders) {
        const { hasReply, replyInfo } = await this.reminderService.checkForReplies(reminder);

        if (hasReply) {
          await this.reminderService.markAsCompleted(
            reminder.id,
            `Reply received from ${replyInfo.from.emailAddress.address} on ${new Date().toISOString()}`,
          );
          this.logger.log(`Reminder ${reminder.id} auto-completed - reply received`);
        }
      }

      // 4. TODO: Create real-time notification for user
      // await this.notificationService.create({
      //   userId,
      //   tenantId,
      //   type: 'new_email',
      //   payload: {
      //     messageId: message.id,
      //     conversationId: message.conversationId,
      //     from: message.from,
      //     subject: message.subject,
      //   },
      // });

      // 5. TODO: Emit WebSocket event when implemented
      // this.websocketGateway.sendToUser(userId, 'email:new', message);
    } catch (error) {
      this.logger.error(`Failed to handle email webhook for message ${messageId}`, error);
    }
  }
}
