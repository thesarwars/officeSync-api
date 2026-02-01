import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Logger } from 'nestjs-pino';
import { Client } from '@microsoft/microsoft-graph-client';
import { eq, and, isNull, lte } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { reminders, users } from '../../schema';
import { IntegrationService } from '../integration/integration.service';
import { QUEUE_NAMES } from '../../core/queue/queues';
import {
  CreateFollowUpReminderDto,
  CreateGeneralReminderDto,
  ReminderDto,
  ReminderType,
  ReminderStatus,
} from './dto/reminder.dto';

/**
 * Reminder Service
 * Handles follow-up reminders and general reminders with reply detection
 */
@Injectable()
export class ReminderService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private db: Database,
    private integrationService: IntegrationService,
    private logger: Logger,
    @InjectQueue(QUEUE_NAMES.REMINDERS) private reminderQueue: Queue,
  ) {}

  /**
   * Create follow-up reminder for email
   */
  async createFollowUpReminder(userId: string, tenantId: string, dto: CreateFollowUpReminderDto): Promise<ReminderDto> {
    const triggerAt = this.parseReminderString(dto.reminderAfter);

    const [reminder] = await this.db
      .insert(reminders)
      .values({
        tenantId,
        userId,
        type: ReminderType.EMAIL_FOLLOWUP,
        targetType: dto.targetType,
        targetId: dto.targetId,
        triggerAt,
        ruleText: dto.reminderAfter,
        body: dto.body,
        note: dto.note,
        status: ReminderStatus.SCHEDULED,
      })
      .returning();

    // Schedule reminder job in BullMQ
    await this.scheduleReminderJob(reminder.id, userId, tenantId, triggerAt);

    return this.mapToDto(reminder);
  }

  /**
   * Create general reminder
   */
  async createGeneralReminder(userId: string, tenantId: string, dto: CreateGeneralReminderDto): Promise<ReminderDto> {
    const triggerAt = new Date(dto.triggerAt);

    const [reminder] = await this.db
      .insert(reminders)
      .values({
        tenantId,
        userId,
        type: ReminderType.GENERAL,
        triggerAt,
        body: dto.body,
        note: dto.note,
        status: ReminderStatus.SCHEDULED,
      })
      .returning();

    // Schedule reminder job in BullMQ
    await this.scheduleReminderJob(reminder.id, userId, tenantId, triggerAt);

    return this.mapToDto(reminder);
  }

  /**
   * Set follow-up reminder on existing email
   */
  async setFollowUpForExistingEmail(
    userId: string,
    tenantId: string,
    messageId: string,
    reminderAfter: string,
    note?: string,
  ): Promise<ReminderDto> {
    const triggerAt = this.parseReminderString(reminderAfter);

    const [reminder] = await this.db
      .insert(reminders)
      .values({
        tenantId,
        userId,
        type: ReminderType.EMAIL_FOLLOWUP,
        targetType: 'message',
        targetId: messageId,
        triggerAt,
        ruleText: reminderAfter,
        note,
        status: ReminderStatus.SCHEDULED,
      })
      .returning();

    // Schedule reminder job in BullMQ
    await this.scheduleReminderJob(reminder.id, userId, tenantId, triggerAt);

    return this.mapToDto(reminder);
  }

  /**
   * Get all reminders for user
   */
  async getReminders(
    userId: string,
    tenantId: string,
    filters?: { status?: string; type?: string },
  ): Promise<ReminderDto[]> {
    const conditions = [eq(reminders.userId, userId), eq(reminders.tenantId, tenantId), isNull(reminders.deletedAt)];

    if (filters?.status) {
      conditions.push(eq(reminders.status, filters.status as any));
    }
    if (filters?.type) {
      conditions.push(eq(reminders.type, filters.type as any));
    }

    const userReminders = await this.db.query.reminders.findMany({
      where: and(...conditions),
      orderBy: (reminders, { desc }) => [desc(reminders.triggerAt)],
    });

    return userReminders.map((r) => this.mapToDto(r));
  }

  /**
   * Get pending reminders (scheduled, not yet triggered)
   */
  async getPendingReminders(userId: string, tenantId: string): Promise<ReminderDto[]> {
    const pending = await this.db.query.reminders.findMany({
      where: and(
        eq(reminders.userId, userId),
        eq(reminders.tenantId, tenantId),
        eq(reminders.status, ReminderStatus.SCHEDULED),
        isNull(reminders.deletedAt),
      ),
      orderBy: (reminders, { asc }) => [asc(reminders.triggerAt)],
    });

    return pending.map((r) => this.mapToDto(r));
  }

  /**
   * Get reminder by ID
   */
  async getReminderById(reminderId: string, userId: string, tenantId: string): Promise<ReminderDto> {
    const reminder = await this.db.query.reminders.findFirst({
      where: and(
        eq(reminders.id, reminderId),
        eq(reminders.userId, userId),
        eq(reminders.tenantId, tenantId),
        isNull(reminders.deletedAt),
      ),
    });

    if (!reminder) {
      throw new NotFoundException('Reminder not found');
    }

    return this.mapToDto(reminder);
  }

  /**
   * Update reminder
   */
  async updateReminder(
    reminderId: string,
    userId: string,
    tenantId: string,
    updates: { triggerAt?: Date; body?: string; note?: string },
  ): Promise<ReminderDto> {
    // Verify reminder exists and belongs to user
    await this.getReminderById(reminderId, userId, tenantId);

    const [updated] = await this.db
      .update(reminders)
      .set({
        ...updates,
        updatedAt: new Date(),
      })
      .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId), eq(reminders.tenantId, tenantId)))
      .returning();

    // If triggerAt is updated, reschedule the job
    if (updates.triggerAt && updated.status === ReminderStatus.SCHEDULED) {
      await this.cancelReminderJob(reminderId);
      await this.scheduleReminderJob(reminderId, userId, tenantId, updates.triggerAt);
    }

    return this.mapToDto(updated);
  }

  /**
   * Cancel reminder
   */
  async cancelReminder(reminderId: string, userId: string, tenantId: string): Promise<void> {
    // Verify reminder exists and belongs to user
    await this.getReminderById(reminderId, userId, tenantId);

    await this.db
      .update(reminders)
      .set({
        status: ReminderStatus.CANCELED,
        statusChangedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId), eq(reminders.tenantId, tenantId)));

    // Cancel the scheduled job
    await this.cancelReminderJob(reminderId);
  }

  /**
   * Delete reminder (soft delete)
   */
  async deleteReminder(reminderId: string, userId: string, tenantId: string): Promise<void> {
    // Verify reminder exists and belongs to user
    await this.getReminderById(reminderId, userId, tenantId);

    await this.db
      .update(reminders)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId), eq(reminders.tenantId, tenantId)));

    // Cancel the scheduled job
    await this.cancelReminderJob(reminderId);
  }

  /**
   * Mark reminder as completed
   */
  async completeReminder(reminderId: string, userId: string, tenantId: string, note?: string): Promise<void> {
    // Verify reminder exists and belongs to user
    await this.getReminderById(reminderId, userId, tenantId);

    await this.db
      .update(reminders)
      .set({
        status: ReminderStatus.COMPLETED,
        note: note ?? undefined,
        statusChangedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId), eq(reminders.tenantId, tenantId)));
  }

  /**
   * Mark reminder as skipped
   */
  async skipReminder(reminderId: string, userId: string, tenantId: string, note?: string): Promise<void> {
    // Verify reminder exists and belongs to user
    await this.getReminderById(reminderId, userId, tenantId);

    await this.db
      .update(reminders)
      .set({
        status: ReminderStatus.SKIPPED,
        note: note ?? undefined,
        statusChangedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId), eq(reminders.tenantId, tenantId)));
  }

  /**
   * Find pending reminders by target (conversation or message)
   */
  async findPendingByTarget(userId: string, targetId: string): Promise<any[]> {
    return this.db.query.reminders.findMany({
      where: and(
        eq(reminders.userId, userId),
        eq(reminders.targetId, targetId),
        eq(reminders.status, ReminderStatus.SCHEDULED),
        isNull(reminders.deletedAt),
      ),
    });
  }

  /**
   * Check if email has received replies
   */
  async checkForReplies(reminder: any): Promise<{ hasReply: boolean; replyInfo?: any }> {
    const graphClient = await this.getGraphClient(reminder.userId);

    try {
      if (reminder.targetType === 'conversation') {
        // Get conversation details and check for new messages
        const messages = await graphClient
          .api(`/me/messages`)
          .filter(
            `conversationId eq '${reminder.targetId}' and receivedDateTime ge ${reminder.createdAt.toISOString()}`,
          )
          .select('id,from,receivedDateTime,subject')
          .get();

        // Get user's email to filter out their own messages
        const userEmail = await this.getUserEmail(reminder.userId);
        const replies = messages.value.filter((msg: any) => msg.from.emailAddress.address !== userEmail);

        if (replies.length > 0) {
          return { hasReply: true, replyInfo: replies[0] };
        }
      } else if (reminder.targetType === 'message') {
        // Get message and check its conversation for replies
        const message = await graphClient.api(`/me/messages/${reminder.targetId}`).select('conversationId').get();

        const messages = await graphClient
          .api(`/me/messages`)
          .filter(
            `conversationId eq '${message.conversationId}' and receivedDateTime ge ${reminder.createdAt.toISOString()}`,
          )
          .select('id,from,receivedDateTime,subject')
          .get();

        const userEmail = await this.getUserEmail(reminder.userId);
        const replies = messages.value.filter((msg: any) => msg.from.emailAddress.address !== userEmail);

        if (replies.length > 0) {
          return { hasReply: true, replyInfo: replies[0] };
        }
      }

      return { hasReply: false };
    } catch (error) {
      this.logger.error('Failed to check for replies', error);
      return { hasReply: false };
    }
  }

  /**
   * Mark reminder as completed
   */
  async markAsCompleted(reminderId: string, note?: string): Promise<void> {
    await this.db
      .update(reminders)
      .set({
        status: ReminderStatus.COMPLETED,
        note,
        statusChangedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(reminders.id, reminderId));
  }

  /**
   * Mark reminder as skipped
   */
  async markAsSkipped(reminderId: string, note?: string): Promise<void> {
    await this.db
      .update(reminders)
      .set({
        status: ReminderStatus.SKIPPED,
        note,
        statusChangedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(reminders.id, reminderId));
  }

  /**
   * Get due reminders (for processor)
   */
  async getDueReminders(): Promise<any[]> {
    const now = new Date();
    return this.db.query.reminders.findMany({
      where: and(
        eq(reminders.status, ReminderStatus.SCHEDULED),
        lte(reminders.triggerAt, now),
        isNull(reminders.deletedAt),
      ),
    });
  }

  /**
   * Schedule reminder job in BullMQ
   */
  private async scheduleReminderJob(
    reminderId: string,
    userId: string,
    tenantId: string,
    triggerAt: Date,
  ): Promise<void> {
    const delay = triggerAt.getTime() - Date.now();

    // Only schedule if trigger time is in the future
    if (delay > 0) {
      await this.reminderQueue.add(
        'process-reminder',
        { reminderId, userId, tenantId },
        {
          jobId: reminderId, // Use reminderId as jobId for easy cancellation
          delay,
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 2000,
          },
          removeOnComplete: true,
          removeOnFail: false,
        },
      );

      this.logger.log(`Scheduled reminder job for reminder ${reminderId} to trigger at ${triggerAt.toISOString()}`);
    } else {
      this.logger.warn(`Reminder ${reminderId} trigger time is in the past, not scheduling`);
    }
  }

  /**
   * Cancel scheduled reminder job
   */
  private async cancelReminderJob(reminderId: string): Promise<void> {
    try {
      const job = await this.reminderQueue.getJob(reminderId);
      if (job) {
        await job.remove();
        this.logger.log(`Cancelled reminder job for reminder ${reminderId}`);
      }
    } catch (error) {
      this.logger.warn(`Failed to cancel reminder job ${reminderId}: ${error.message}`);
    }
  }

  /**
   * Parse reminder string like "+3 days" into Date
   */
  parseReminderString(reminderStr: string): Date {
    const now = new Date();

    // Check if it's an ISO date string
    if (reminderStr.includes('T') || reminderStr.includes('Z')) {
      return new Date(reminderStr);
    }

    // Parse relative time: "+3 days", "+1 week", "+2 hours"
    const match = reminderStr.match(/^\+?(\d+)\s*(minute|hour|day|week|month)s?$/i);
    if (!match) {
      throw new BadRequestException(`Invalid reminder format: ${reminderStr}`);
    }

    const value = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();

    switch (unit) {
      case 'minute':
        now.setMinutes(now.getMinutes() + value);
        break;
      case 'hour':
        now.setHours(now.getHours() + value);
        break;
      case 'day':
        now.setDate(now.getDate() + value);
        break;
      case 'week':
        now.setDate(now.getDate() + value * 7);
        break;
      case 'month':
        now.setMonth(now.getMonth() + value);
        break;
      default:
        throw new BadRequestException(`Invalid time unit: ${unit}`);
    }

    return now;
  }

  /**
   * Get user's email address
   */
  private async getUserEmail(userId: string): Promise<string> {
    const user = await this.db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user.email;
  }

  /**
   * Get Graph API client for user
   */
  private async getGraphClient(userId: string): Promise<Client> {
    const accessToken = await this.integrationService['getAccessTokenForUser'](userId);

    return Client.init({
      authProvider: (done) => {
        done(null, accessToken);
      },
    });
  }

  /**
   * Format reminder type to human-readable string
   * Example: "email_followup" -> "Email followup"
   */
  private formatReminderType(type: string): string {
    return type
      .split('_')
      .map((word, index) => {
        // Capitalize first word, lowercase rest
        if (index === 0) {
          return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
        }
        return word.toLowerCase();
      })
      .join(' ');
  }

  /**
   * Map database reminder to DTO
   */
  private mapToDto(reminder: any): ReminderDto {
    return {
      id: reminder.id,
      tenantId: reminder.tenantId,
      userId: reminder.userId,
      type: reminder.type as ReminderType,
      targetType: reminder.targetType,
      targetId: reminder.targetId,
      triggerAt: reminder.triggerAt,
      ruleText: reminder.ruleText,
      body: reminder.body || this.formatReminderType(reminder.type),
      note: reminder.note,
      status: reminder.status as ReminderStatus,
      statusChangedAt: reminder.statusChangedAt,
      createdAt: reminder.createdAt,
      updatedAt: reminder.updatedAt,
    };
  }
}
