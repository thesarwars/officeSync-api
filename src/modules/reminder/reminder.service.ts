import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { EntitlementsService } from '../billing/entitlements.service';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Logger } from 'nestjs-pino';
import { Client } from '@microsoft/microsoft-graph-client';
import { eq, and, isNull, lte, inArray } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { reminders, users } from '../../schema';
import { TokenService, TokenProviderType } from '../token/token.service';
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
    private tokenService: TokenService,
    private logger: Logger,
    @InjectQueue(QUEUE_NAMES.REMINDERS) private reminderQueue: Queue,
    private entitlements: EntitlementsService,
  ) {}

  /**
   * Create follow-up reminder for email
   */
  async createFollowUpReminder(
    userId: string,
    tenantId: string,
    dto: CreateFollowUpReminderDto,
    conversationId?: string,
  ): Promise<ReminderDto> {
    // Feature gate (EPIC-03): follow-up reminders are a paid feature.
    await this.entitlements.assertFeature(tenantId, 'followUpReminders');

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
        title: dto.title || 'Email followup',
        note: dto.note || '',
        conversationId: conversationId || null,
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
        title: dto.title,
        note: dto.note || '',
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
    title?: string,
    note?: string,
    conversationId?: string,
  ): Promise<ReminderDto> {
    // Feature gate (EPIC-03): follow-up reminders are a paid feature.
    await this.entitlements.assertFeature(tenantId, 'followUpReminders');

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
        title: title || 'Email followup',
        note: note || '',
        conversationId: conversationId || null,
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
    updates: { triggerAt?: Date; title?: string; note?: string },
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
   * Find pending follow-up reminders by conversationId
   * Searches the dedicated conversationId column (not targetId)
   * Used by the webhook handler when a new email arrives in a conversation
   */
  async findPendingByConversationId(userId: string, conversationId: string): Promise<any[]> {
    return this.db.query.reminders.findMany({
      where: and(
        eq(reminders.userId, userId),
        eq(reminders.conversationId, conversationId),
        eq(reminders.status, ReminderStatus.SCHEDULED),
        eq(reminders.type, ReminderType.EMAIL_FOLLOWUP),
        isNull(reminders.deletedAt),
      ),
    });
  }

  /**
   * Auto-skip a follow-up reminder because a reply was received
   * Updates the status to SKIPPED, sets a descriptive note, and cancels the BullMQ job
   * Called directly from the webhook handler when we already know a reply arrived
   */
  async autoSkipForReply(reminderId: string, replyFrom: string, replySubject?: string): Promise<void> {
    const skipNote = replySubject
      ? `Reply received from ${replyFrom} ("${replySubject}"). Follow-up reminder auto-skipped.`
      : `Reply received from ${replyFrom}. Follow-up reminder auto-skipped.`;

    await this.db
      .update(reminders)
      .set({
        status: ReminderStatus.SKIPPED,
        note: skipNote,
        statusChangedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(reminders.id, reminderId), eq(reminders.status, ReminderStatus.SCHEDULED)));

    // Cancel the scheduled BullMQ job so it doesn't fire later
    await this.cancelReminderJob(reminderId);

    this.logger.log(`Auto-skipped reminder ${reminderId} - reply received from ${replyFrom}`);
  }

  /**
   * Batch fetch reminders by messageIds
   * Returns a map of messageId -> reminder
   */
  async findRemindersByMessageIds(userId: string, messageIds: string[]): Promise<Map<string, any>> {
    if (!messageIds || messageIds.length === 0) {
      return new Map();
    }

    const remindersList = await this.db.query.reminders.findMany({
      where: and(
        eq(reminders.userId, userId),
        eq(reminders.targetType, 'message'),
        inArray(reminders.targetId, messageIds),
        isNull(reminders.deletedAt),
      ),
    });

    // Create map with latest reminder for each messageId
    const remindersMap = new Map<string, any>();
    remindersList.forEach((reminder) => {
      if (!reminder.targetId) return;
      const existingReminder = remindersMap.get(reminder.targetId);
      if (!existingReminder || reminder.createdAt > existingReminder.createdAt) {
        remindersMap.set(reminder.targetId, reminder);
      }
    });

    return remindersMap;
  }

  /**
   * Batch fetch reminders by conversationIds
   * Returns a map of conversationId -> reminder
   */
  async findRemindersByConversationIds(userId: string, conversationIds: string[]): Promise<Map<string, any>> {
    if (!conversationIds || conversationIds.length === 0) {
      return new Map();
    }

    const remindersList = await this.db.query.reminders.findMany({
      where: and(
        eq(reminders.userId, userId),
        inArray(reminders.conversationId, conversationIds),
        isNull(reminders.deletedAt),
      ),
    });

    // Create map with latest reminder for each conversationId
    const remindersMap = new Map<string, any>();
    remindersList.forEach((reminder) => {
      if (!reminder.conversationId) return;
      const existingReminder = remindersMap.get(reminder.conversationId);
      if (!existingReminder || reminder.createdAt > existingReminder.createdAt) {
        remindersMap.set(reminder.conversationId, reminder);
      }
    });

    return remindersMap;
  }

  /**
   * Check if conversation has received replies from others after a specific date
   * @param userId - User ID
   * @param conversationId - Conversation ID to check
   * @param afterDate - Only check for messages received after this date
   * @returns Object with hasReply flag and reply info if found
   */
  async checkConversationForReplies(
    userId: string,
    conversationId: string,
    afterDate: Date,
  ): Promise<{ hasReply: boolean; replyInfo?: any }> {
    const graphClient = await this.getGraphClient(userId);

    try {
      const encodedConvId = encodeURIComponent(conversationId);
      const afterDateIso = afterDate.toISOString();

      // Get user's email first to identify original recipients
      const userEmail = await this.getUserEmail(userId);

      // Query only INBOX folder to get incoming messages (replies)
      // This avoids picking up sent messages from the same conversation
      const messages = await graphClient
        .api(`/me/mailFolders/inbox/messages`)
        .filter(`conversationId eq '${encodedConvId}' and receivedDateTime ge ${afterDateIso}`)
        .select('id,from,receivedDateTime,subject')
        .top(50)
        .get();

      if (!messages.value || messages.value.length === 0) {
        return { hasReply: false };
      }

      // Sort messages by receivedDateTime descending (newest first)
      const sortedMessages = messages.value.sort((a: any, b: any) => {
        const dateA = new Date(a.receivedDateTime).getTime();
        const dateB = new Date(b.receivedDateTime).getTime();
        return dateB - dateA;
      });

      // Filter for replies from others (not from the user)
      // Since we're querying inbox, these should already be incoming messages
      // But we double-check to ensure they're not from the user
      const replies = sortedMessages.filter((msg: any) => {
        const senderEmail = msg.from?.emailAddress?.address;
        return senderEmail && senderEmail.toLowerCase() !== userEmail.toLowerCase();
      });

      if (replies.length > 0) {
        return {
          hasReply: true,
          replyInfo: {
            from: replies[0].from?.emailAddress?.address,
            receivedAt: replies[0].receivedDateTime,
            subject: replies[0].subject,
          },
        };
      }

      return { hasReply: false };
    } catch (error) {
      this.logger.error(`Failed to check conversation ${conversationId} for replies`);
      this.logger.debug(error);
      return { hasReply: false };
    }
  }

  /**
   * Check if email has received replies and auto-skip reminder if found
   * @param reminder - Reminder object to check
   * @returns Object with hasReply flag and updated reminder status
   */
  async checkForRepliesAndAutoSkip(reminder: any): Promise<{ hasReply: boolean; replyInfo?: any }> {
    try {
      // Only check if reminder is still scheduled
      if (reminder.status !== ReminderStatus.SCHEDULED) {
        return { hasReply: false };
      }

      // Get conversationId based on targetType
      let conversationId = reminder.conversationId;

      // If conversationId is not stored, try to fetch it
      if (!conversationId && reminder.targetType === 'message' && reminder.targetId) {
        try {
          const graphClient = await this.getGraphClient(reminder.userId);
          const message = await graphClient.api(`/me/messages/${reminder.targetId}`).select('conversationId').get();
          conversationId = message.conversationId;
        } catch (error) {
          this.logger.warn(`Failed to fetch conversationId for message ${reminder.targetId}`, error);
          return { hasReply: false };
        }
      }

      if (!conversationId) {
        this.logger.warn(`No conversationId available for reminder ${reminder.id}`);
        return { hasReply: false };
      }

      // Check for replies after the reminder was created
      const result = await this.checkConversationForReplies(reminder.userId, conversationId, reminder.createdAt);

      // If reply found, auto-skip the reminder
      if (result.hasReply) {
        const replyFrom = result.replyInfo?.from || 'recipient';
        const skipNote = `Email already received a reply from ${replyFrom}. Auto-skipped.`;

        await this.db
          .update(reminders)
          .set({
            status: ReminderStatus.SKIPPED,
            note: reminder.note ? `${reminder.note}\n\n${skipNote}` : skipNote,
            statusChangedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(reminders.id, reminder.id));

        // Cancel the scheduled BullMQ job so it doesn't fire later
        await this.cancelReminderJob(reminder.id);

        this.logger.log(`Auto-skipped reminder ${reminder.id} - email already received reply`);
      }

      return result;
    } catch (error) {
      this.logger.error(`Failed to check for replies and auto-skip for reminder ${reminder.id}`);
      this.logger.debug(error);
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
    const accessToken = await this.tokenService.getAccessTokenForUser(userId, TokenProviderType.MICROSOFT);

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
      title: reminder.title || this.formatReminderType(reminder.type),
      note: reminder.note || '',
      conversationId: reminder.conversationId,
      status: reminder.status as ReminderStatus,
      statusChangedAt: reminder.statusChangedAt,
      createdAt: reminder.createdAt,
      updatedAt: reminder.updatedAt,
    };
  }
}
