import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Logger, Inject } from '@nestjs/common';
import { Job } from 'bullmq';
import { QUEUE_NAMES } from '../../../core/queue/queues';
import { DRIZZLE_CLIENT, type Database } from '../../../core/db';
import { reminders } from '../../notification/schema/notification.schema';
import { eq, and } from 'drizzle-orm';
import { NotificationService } from '../../notification/notification.service';
import { NotificationType } from '../../notification/enums/notification-type.enum';
import { AppWebSocketGateway } from '../../websocket/websocket.gateway';
import { ReminderEventDto } from '../../websocket/dto/websocket-event.dto';
import { ReminderService } from '../reminder.service';

/**
 * Reminder job data interface
 */
interface ReminderJobData {
  reminderId: string;
  userId: string;
  tenantId: string;
}

/**
 * Reminder Processor
 * Processes scheduled reminders using BullMQ
 * Triggers notifications and WebSocket events when reminders fire
 */
@Processor(QUEUE_NAMES.REMINDERS)
export class ReminderProcessor extends WorkerHost {
  private readonly logger = new Logger(ReminderProcessor.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly notificationService: NotificationService,
    private readonly wsGateway: AppWebSocketGateway,
    private readonly reminderService: ReminderService,
  ) {
    super();
  }

  /**
   * Process reminder job
   */
  async process(job: Job<ReminderJobData>): Promise<void> {
    const { reminderId, userId, tenantId } = job.data;

    this.logger.log(`Processing reminder job: ${job.id} for reminder: ${reminderId}`);

    try {
      // Fetch reminder from database
      const [reminder] = await this.db
        .select()
        .from(reminders)
        .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId), eq(reminders.tenantId, tenantId)))
        .limit(1);

      if (!reminder) {
        this.logger.warn(`Reminder ${reminderId} not found, skipping`);
        return;
      }

      // Check if reminder is still in scheduled status
      if (reminder.status !== 'scheduled') {
        this.logger.log(`Reminder ${reminderId} is not in scheduled status (${reminder.status}), skipping`);
        return;
      }

      // Check for replies before triggering (final check)
      const replyCheck = await this.reminderService.checkForRepliesAndAutoSkip(reminder);

      if (replyCheck.hasReply) {
        // Email got a reply - send notification about reply received
        const replyFrom = replyCheck.replyInfo?.from || 'recipient';
        await this.notificationService.createInternal(
          tenantId,
          {
            userId,
            type: NotificationType.REMINDER,
            payload: {
              reminderId: reminder.id,
              reminderType: reminder.type,
              title: reminder.title,
              note: reminder.note,
              targetType: reminder.targetType,
              targetId: reminder.targetId,
              conversationId: reminder.conversationId,
              status: 'skipped',
              hasReply: true,
              replyFrom,
              message: `Good news! Your email "${reminder.title}" already received a reply from ${replyFrom}.`,
            },
          },
          false, // Skip notification:new WS event — reminder:reply-received is emitted below
        );

        // Emit WebSocket event
        const reminderEvent: ReminderEventDto = {
          id: reminder.id,
          userId: reminder.userId,
          type: reminder.type,
          title: reminder.title || '',
          note: reminder.note || undefined,
          conversationId: reminder.conversationId || undefined,
          targetType: reminder.targetType || undefined,
          targetId: reminder.targetId || undefined,
          status: 'skipped',
          triggerAt: reminder.triggerAt.toISOString(),
          createdAt: reminder.createdAt.toISOString(),
        };

        try {
          this.logger.log(`[WebSocket] Emitting reminder:reply-received to user:${userId}`);
          this.wsGateway.emitToUser(userId, 'reminder:reply-received', reminderEvent);
        } catch (error) {
          this.logger.error(`[WebSocket] Failed to emit reminder:reply-received: ${error.message}`);
        }

        this.logger.log(`Reminder ${reminderId} auto-skipped - email already received reply`);
        return;
      }

      // No reply - send reminder notification (silent: reminder:triggered WS event is emitted below)
      const timePeriod = this.calculateTimePeriod(reminder.createdAt, new Date());
      await this.notificationService.createInternal(
        tenantId,
        {
          userId,
          type: NotificationType.REMINDER,
          payload: {
            reminderId: reminder.id,
            reminderType: reminder.type,
            title: reminder.title,
            note: reminder.note,
            targetType: reminder.targetType,
            targetId: reminder.targetId,
            conversationId: reminder.conversationId,
            triggerAt: reminder.triggerAt.toISOString(),
            hasReply: false,
            message: `Reminder: Your email "${reminder.title || reminder.note}" hasn't received a reply in the past ${timePeriod}.`,
          },
        },
        false, // Skip notification:new WS event — reminder:triggered is emitted below
      );

      // Emit WebSocket event for reminder
      const reminderEvent: ReminderEventDto = {
        id: reminder.id,
        userId: reminder.userId,
        type: reminder.type,
        title: reminder.title || '',
        note: reminder.note || undefined,
        conversationId: reminder.conversationId || undefined,
        targetType: reminder.targetType || undefined,
        targetId: reminder.targetId || undefined,
        status: 'completed',
        triggerAt: reminder.triggerAt.toISOString(),
        createdAt: reminder.createdAt.toISOString(),
      };

      try {
        this.logger.log(`[WebSocket] Emitting reminder:triggered to user:${userId}`);
        this.wsGateway.emitToUser(userId, 'reminder:triggered', reminderEvent);
        this.logger.log(`[WebSocket] Successfully emitted reminder:triggered`);
      } catch (error) {
        this.logger.error(`[WebSocket] Failed to emit reminder:triggered: ${error.message}`);
      }

      // Update reminder status to completed
      await this.db
        .update(reminders)
        .set({
          status: 'completed',
          statusChangedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(reminders.id, reminderId));

      this.logger.log(`Reminder ${reminderId} processed successfully and marked as completed`);
    } catch (error) {
      this.logger.error(`Error processing reminder ${reminderId}: ${error.message}`, error.stack);
      throw error; // Re-throw to trigger job retry
    }
  }

  /**
   * Handle job completion
   */
  @OnWorkerEvent('completed')
  onCompleted(job: Job<ReminderJobData>) {
    const { reminderId } = job.data;
    this.logger.log(`Reminder job completed successfully: ${job.id} (Reminder: ${reminderId})`);
  }

  /**
   * Handle job failure
   */
  @OnWorkerEvent('failed')
  onFailed(job: Job<ReminderJobData>, error: Error) {
    const { reminderId } = job.data;
    this.logger.error(`Reminder job failed: ${job.id} (Reminder: ${reminderId})`, error.stack);
  }

  /**
   * Handle job retry
   */
  @OnWorkerEvent('active')
  onActive(job: Job<ReminderJobData>) {
    const { reminderId } = job.data;
    this.logger.log(`Reminder job started: ${job.id} (Reminder: ${reminderId}, Attempt: ${job.attemptsMade + 1})`);
  }

  /**
   * Calculate human-readable time period between two dates
   */
  private calculateTimePeriod(startDate: Date, endDate: Date): string {
    const diffMs = endDate.getTime() - startDate.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    const diffMinutes = Math.floor(diffMs / (1000 * 60));

    if (diffDays > 0) {
      return `${diffDays} day${diffDays > 1 ? 's' : ''}`;
    } else if (diffHours > 0) {
      return `${diffHours} hour${diffHours > 1 ? 's' : ''}`;
    } else if (diffMinutes > 0) {
      return `${diffMinutes} minute${diffMinutes > 1 ? 's' : ''}`;
    } else {
      return 'a few moments';
    }
  }
}
