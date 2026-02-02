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

      // Create notification
      await this.notificationService.createInternal(tenantId, {
        userId,
        type: NotificationType.REMINDER,
        payload: {
          reminderId: reminder.id,
          reminderType: reminder.type,
          body: reminder.body,
          note: reminder.note,
          targetType: reminder.targetType,
          targetId: reminder.targetId,
          triggerAt: reminder.triggerAt.toISOString(),
          message: reminder.body || 'You have a reminder',
        },
      });

      // Emit WebSocket event for reminder
      const reminderEvent: ReminderEventDto = {
        id: reminder.id,
        userId: reminder.userId,
        type: reminder.type,
        body: reminder.body || '',
        note: reminder.note || undefined,
        targetType: reminder.targetType || undefined,
        targetId: reminder.targetId || undefined,
        triggerAt: reminder.triggerAt.toISOString(),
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
}
