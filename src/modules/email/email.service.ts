import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
// import { Logger } from 'nestjs-pino';
import { Client } from '@microsoft/microsoft-graph-client';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
// import { IntegrationService } from '../integration/integration.service';
import { projectEmails, taskEmails } from '../../schema';
import {
  EmailFolder,
  EmailMessageDto,
  EmailConversationDto,
  EmailListResponseDto,
  ListMessagesQueryDto,
  SendEmailDto,
  ReplyEmailDto,
  ForwardEmailDto,
  SetFollowUpDto,
  MailFoldersDto,
  EmailRecipientDto,
} from './dto/email.dto';
import { TokenProviderType, TokenService } from '../token/token.service';
import { ReminderService } from '../reminder/reminder.service';

/**
 * Email Service
 * Handles Microsoft Outlook email operations via Graph API
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private db: Database,
    private tokenService: TokenService,
    private reminderService: ReminderService,
  ) {}

  /**
   * Get Graph API client for user
   */
  private async getGraphClient(userId: string): Promise<Client> {
    try {
      const accessToken = await this.tokenService.getAccessTokenForUser(userId, TokenProviderType.MICROSOFT);

      if (!accessToken) {
        throw new UnauthorizedException('Microsoft outlook integration not configured for user');
      }

      return Client.init({
        authProvider: (done) => {
          done(null, accessToken);
        },
      });
    } catch (error: any) {
      this.logger.error(`Failed to initialize Graph client: ${error.message}`, error.stack);
      throw new BadRequestException('Failed to initialize Graph client');
    }
  }

  /**
   * List mail folders
   */
  async getMailFolders(userId: string): Promise<MailFoldersDto> {
    const graphClient = await this.getGraphClient(userId);

    try {
      const response = await graphClient
        .api('/me/mailFolders')
        .select('id,displayName,parentFolderId,childFolderCount,unreadItemCount,totalItemCount')
        .get();

      return {
        folders: response.value || [],
      };
    } catch (error) {
      this.logger.error('Failed to fetch mail folders', error);
      throw new BadRequestException('Failed to fetch mail folders');
    }
  }

  /**
   * List messages with filters
   */
  async listMessages(userId: string, query: ListMessagesQueryDto): Promise<EmailListResponseDto> {
    const graphClient = await this.getGraphClient(userId);
    const folder = query.folder || EmailFolder.INBOX;

    try {
      const apiUrl = `/me/mailFolders/${folder}/messages`;
      let request = graphClient
        .api(apiUrl)
        .select(
          'id,conversationId,subject,from,toRecipients,ccRecipients,bccRecipients,' +
            'bodyPreview,isRead,isDraft,hasAttachments,importance,receivedDateTime,sentDateTime,flag',
        );

      // Apply filters
      if (query.unreadOnly) {
        request = request.filter('isRead eq false');
      }

      if (query.filter) {
        request = request.filter(query.filter);
      }

      if (query.search) {
        request = request.search(`"${query.search}"`);
      }

      // Pagination
      request = request.top(query.top || 50);

      // Only apply skip if no search is performed
      // TODO: Graph API skip behaves differently with search. Need to handle nextLink for accurate pagination, using `@odata.nextLink` instead.
      if (!query.search) {
        request = request.skip(query.skip || 0);
      }

      const response = await request.get();

      const messages: EmailMessageDto[] = (response.value || []).map((msg: any) => this.mapGraphMessageToDto(msg));

      return {
        messages,
        totalCount: response['@odata.count'] || messages.length,
        nextLink: response['@odata.nextLink'],
      };
    } catch (error: any) {
      this.logger.error(`Failed to list messages: ${error.message}`, error.stack, 'EmailService');
      this.logger.error(`Full error: ${JSON.stringify(error, null, 2)}`);
      throw new BadRequestException(error.message || 'Failed to list messages');
    }
  }

  /**
   * Get single message by ID
   */
  async getMessage(userId: string, messageId: string): Promise<EmailMessageDto> {
    const graphClient = await this.getGraphClient(userId);

    try {
      const message = await graphClient
        .api(`/me/messages/${messageId}`)
        .select(
          'id,conversationId,subject,from,toRecipients,ccRecipients,bccRecipients,' +
            'body,bodyPreview,isRead,isDraft,hasAttachments,importance,receivedDateTime,sentDateTime,flag',
        )
        .expand('attachments')
        .get();

      const dto = this.mapGraphMessageToDto(message, true);

      // Auto-mark as read (like Outlook client behavior)
      if (!dto.isRead) {
        try {
          await this.markEmailAsRead(userId, messageId);
          dto.isRead = true; // Update DTO to reflect the change
        } catch (error) {
          this.logger.warn(`Failed to auto-mark message ${messageId} as read`, error);
          // Don't throw - message was retrieved successfully
        }
      }

      return dto;
    } catch (error) {
      this.logger.error('Failed to get message', error);
      throw new NotFoundException('Message not found');
    }
  }

  /**
   * Get conversation by ID
   */
  async getConversation(userId: string, conversationId: string): Promise<EmailConversationDto> {
    const graphClient = await this.getGraphClient(userId);

    try {
      const encodedConvId = encodeURIComponent(conversationId);

      // Get all messages in the conversation
      const response = await graphClient
        .api(`/me/messages`)
        .filter(`conversationId eq '${encodedConvId}'`)
        .select(
          'id,conversationId,subject,from,toRecipients,ccRecipients,bccRecipients,' +
            'body,bodyPreview,isRead,isDraft,hasAttachments,importance,receivedDateTime,sentDateTime',
        )
        // .orderby('receivedDateTime desc')
        .get();

      const messages: EmailMessageDto[] = (response.value || []).map((msg: any) =>
        this.mapGraphMessageToDto(msg, true),
      );

      if (messages.length === 0) {
        throw new NotFoundException('Conversation not found');
      }

      // Auto-mark all unread messages in conversation as read (like Outlook client behavior)
      const unreadMessageIds = messages.filter((msg) => !msg.isRead).map((msg) => msg.id);
      if (unreadMessageIds.length > 0) {
        try {
          await Promise.all(unreadMessageIds.map((msgId) => this.markEmailAsRead(userId, msgId)));
          // Update DTOs to reflect the change
          messages.forEach((msg) => {
            if (unreadMessageIds.includes(msg.id)) {
              msg.isRead = true;
            }
          });
        } catch (error) {
          this.logger.warn(`Failed to auto-mark some messages in conversation as read`, error);
          // Don't throw - conversation was retrieved successfully
        }
      }

      // Extract unique senders
      const uniqueSenders = [...new Set(messages.map((msg) => msg.from.email))];

      return {
        id: conversationId,
        topic: messages[0].subject,
        messages,
        hasAttachments: messages.some((msg) => msg.hasAttachments),
        lastDeliveredDateTime: messages[0].receivedDateTime,
        uniqueSenders,
        preview: messages[0].bodyPreview,
      };
    } catch (error) {
      this.logger.error('Failed to get conversation', error.stack);
      throw new NotFoundException('Conversation not found');
    }
  }

  /**
   * Get lightweight conversation summaries for multiple conversation IDs
   * Returns latest message from each conversation for inbox-style list view
   */
  async getConversationSummaries(userId: string, conversationIds: string[]): Promise<Map<string, EmailMessageDto>> {
    if (!conversationIds || conversationIds.length === 0) {
      return new Map();
    }

    const graphClient = await this.getGraphClient(userId);
    const summaries = new Map<string, EmailMessageDto>();

    try {
      // Batch fetch latest message from each conversation in parallel
      const promises = conversationIds.map(async (conversationId) => {
        try {
          const encodedConvId = encodeURIComponent(conversationId);

          // Get only the latest message from this conversation
          const response = await graphClient
            .api('/me/messages')
            .filter(`conversationId eq '${encodedConvId}'`)
            .select(
              'id,conversationId,subject,from,toRecipients,ccRecipients,bccRecipients,' +
                'bodyPreview,isRead,isDraft,hasAttachments,importance,receivedDateTime,sentDateTime,flag',
            )
            // .orderby('receivedDateTime desc')
            .top(1)
            .get();

          if (response.value && response.value.length > 0) {
            const latestMessage = this.mapGraphMessageToDto(response.value[0]);
            summaries.set(conversationId, latestMessage);
          }
        } catch (error) {
          this.logger.warn(`Failed to fetch conversation summary for ${conversationId}`, error);
          this.logger.debug(error);
          // Skip this conversation but continue with others
        }
      });

      await Promise.all(promises);

      return summaries;
    } catch (error) {
      this.logger.error('Failed to fetch conversation summaries', error);
      throw new BadRequestException('Failed to fetch conversation summaries');
    }
  }

  /**
   * Get multiple messages by their IDs (batch fetch)
   * Returns a Map for O(1) lookup by message ID
   */
  async getMessagesByIds(userId: string, messageIds: string[]): Promise<Map<string, EmailMessageDto>> {
    if (!messageIds || messageIds.length === 0) {
      return new Map();
    }

    const graphClient = await this.getGraphClient(userId);
    const messagesMap = new Map<string, EmailMessageDto>();

    try {
      // Fetch messages in parallel
      const promises = messageIds.map(async (messageId) => {
        try {
          // const encodedMsgId = encodeURIComponent(messageId);

          const message = await graphClient
            .api(`/me/messages/${messageId}`)
            .select(
              'id,conversationId,subject,from,toRecipients,ccRecipients,bccRecipients,' +
                'body,bodyPreview,isRead,isDraft,hasAttachments,importance,receivedDateTime,sentDateTime,flag',
            )
            .get();

          const messageDto = this.mapGraphMessageToDto(message, true);

          // Debugging
          // this.logger.debug(`Fetched message ${messageId}: ${JSON.stringify(message)}`);
          // this.logger.debug(`Mapped message DTO for ${messageId}: ${JSON.stringify(messageDto)}`);

          messagesMap.set(messageId, messageDto);
        } catch (error) {
          this.logger.warn(`Failed to fetch message ${messageId}`, error);
          this.logger.debug(error);
          // Skip this message but continue with others
        }
      });

      await Promise.all(promises);

      return messagesMap;
    } catch (error) {
      this.logger.error('Failed to fetch messages by IDs', error);
      throw new BadRequestException('Failed to fetch messages');
    }
  }

  /**
   * Send new email
   * Refined send email process to create draft first, then send. This allows retrieval of message ID and details properly.
   * Optionally links email to project or task after sending.
   */
  async sendEmail(userId: string, tenantId: string, emailDto: SendEmailDto): Promise<EmailMessageDto> {
    const graphClient = await this.getGraphClient(userId);

    try {
      // Step 1: Build the message object
      const message = {
        subject: emailDto.subject,
        body: {
          contentType: emailDto.bodyType || 'HTML',
          content: emailDto.body,
        },
        toRecipients: emailDto.toRecipients.map((r) => ({
          emailAddress: { address: r.email, name: r.name },
        })),
        ccRecipients: emailDto.ccRecipients?.map((r) => ({
          emailAddress: { address: r.email, name: r.name },
        })),
        bccRecipients: emailDto.bccRecipients?.map((r) => ({
          emailAddress: { address: r.email, name: r.name },
        })),
        importance: emailDto.importance || 'normal',
      };

      // Step 2: Create draft
      // Since Graph API sendMail doesn't return the message, creating a draft first will help to get the message ID and details
      const draft = await graphClient.api('/me/messages').post(message);

      // Step 3: Send draft (must pass `{}` to satisfy typings)
      await graphClient.api(`/me/messages/${draft.id}/send`).post({});

      // Step 4: Fetch updated message for authoritative state
      const updatedMessage = await graphClient.api(`/me/messages/${draft.id}`).get();
      const dto = this.mapGraphMessageToDto(updatedMessage);

      dto.isDraft = false; // Ensure it's marked as sent
      if (!dto.sentDateTime) {
        dto.sentDateTime = new Date(); // Set sent time if missing
      }

      // Step 5: Set follow-up reminder if requested
      if (emailDto.followUpReminder) {
        try {
          await this.setFollowUp(userId, tenantId, draft.id, emailDto.followUpReminder);
        } catch (error) {
          this.logger.error('Failed to set follow-up after sending email', error);
          this.logger.debug(error);
        }
      }

      // Step 6: Link to project if projectId provided
      if (emailDto.projectId) {
        try {
          await this.linkEmailToProject(emailDto.projectId, dto.conversationId, dto.subject, userId);
          this.logger.log(`Email conversation linked to project ${emailDto.projectId}`);
        } catch (error) {
          this.logger.error(`Failed to link email to project ${emailDto.projectId}`, error);
          // Don't throw - email was sent successfully, linking is a non-critical failure
        }
      }

      // Step 7: Link to task if taskId provided
      if (emailDto.taskId) {
        try {
          await this.linkEmailToTask(emailDto.taskId, dto.id, dto.subject, userId);
          this.logger.log(`Email message linked to task ${emailDto.taskId}`);
        } catch (error) {
          this.logger.error(`Failed to link email to task ${emailDto.taskId}`, error);
          // Don't throw - email was sent successfully, linking is a non-critical failure
        }
      }

      return dto;
    } catch (error: any) {
      this.logger.error(`Failed to send email: ${error.message}`, error.stack, 'EmailService');
      throw new BadRequestException(error.message || 'Failed to send email');
    }
  }

  /**
   * Reply to email
   */
  async replyToEmail(userId: string, messageId: string, replyDto: ReplyEmailDto): Promise<void> {
    const graphClient = await this.getGraphClient(userId);

    try {
      const endpoint = replyDto.replyAll ? `/me/messages/${messageId}/replyAll` : `/me/messages/${messageId}/reply`;

      await graphClient.api(endpoint).post({
        comment: replyDto.body,
      });
    } catch (error) {
      this.logger.error('Failed to reply to email', error);
      throw new BadRequestException('Failed to reply to email');
    }
  }

  /**
   * Forward email
   */
  async forwardEmail(userId: string, messageId: string, forwardDto: ForwardEmailDto): Promise<void> {
    const graphClient = await this.getGraphClient(userId);

    try {
      await graphClient.api(`/me/messages/${messageId}/forward`).post({
        comment: forwardDto.comment || '',
        toRecipients: forwardDto.toRecipients.map((r) => ({
          emailAddress: { address: r.email, name: r.name },
        })),
      });
    } catch (error) {
      this.logger.error('Failed to forward email', error);
      throw new BadRequestException('Failed to forward email');
    }
  }

  /**
   * Mark email as read
   */
  async markEmailAsRead(userId: string, messageId: string): Promise<void> {
    const graphClient = await this.getGraphClient(userId);

    try {
      await graphClient.api(`/me/messages/${messageId}`).patch({
        isRead: true,
      });
    } catch (error) {
      this.logger.error(`Failed to mark email ${messageId} as read`, error);
      throw new BadRequestException('Failed to mark email as read');
    }
  }

  /**
   * Mark email as unread
   */
  async markEmailAsUnread(userId: string, messageId: string): Promise<void> {
    const graphClient = await this.getGraphClient(userId);

    try {
      await graphClient.api(`/me/messages/${messageId}`).patch({
        isRead: false,
      });
    } catch (error) {
      this.logger.error(`Failed to mark email ${messageId} as unread`, error);
      throw new BadRequestException('Failed to mark email as unread');
    }
  }

  /**
   * Mark multiple emails as read (batch operation)
   */
  async markMultipleEmailsAsRead(userId: string, messageIds: string[]): Promise<void> {
    if (!messageIds || messageIds.length === 0) {
      return;
    }

    const graphClient = await this.getGraphClient(userId);

    try {
      // Process all messages in parallel
      const promises = messageIds.map(async (messageId) => {
        try {
          await graphClient.api(`/me/messages/${messageId}`).patch({
            isRead: true,
          });
        } catch (error) {
          this.logger.warn(`Failed to mark email ${messageId} as read in batch operation`, error);
          // Continue with other messages even if one fails
        }
      });

      await Promise.all(promises);
    } catch (error) {
      this.logger.error('Failed to mark multiple emails as read', error);
      throw new BadRequestException('Failed to mark multiple emails as read');
    }
  }

  /**
   * Mark multiple emails as unread (batch operation)
   */
  async markMultipleEmailsAsUnread(userId: string, messageIds: string[]): Promise<void> {
    if (!messageIds || messageIds.length === 0) {
      return;
    }

    const graphClient = await this.getGraphClient(userId);

    try {
      // Process all messages in parallel
      const promises = messageIds.map(async (messageId) => {
        try {
          await graphClient.api(`/me/messages/${messageId}`).patch({
            isRead: false,
          });
        } catch (error) {
          this.logger.warn(`Failed to mark email ${messageId} as unread in batch operation`, error);
          // Continue with other messages even if one fails
        }
      });

      await Promise.all(promises);
    } catch (error) {
      this.logger.error('Failed to mark multiple emails as unread', error);
      throw new BadRequestException('Failed to mark multiple emails as unread');
    }
  }

  /**
   * Set follow-up reminder
   */
  async setFollowUp(userId: string, tenantId: string, messageId: string, followUpDto: SetFollowUpDto): Promise<void> {
    const graphClient = await this.getGraphClient(userId);

    try {
      // TODO: Set a follow-up reminder internally using the reminder service
      const reminderAfer = followUpDto.dueDateString || null;
      if (!reminderAfer) {
        throw new BadRequestException('Due date string is required for follow-up reminder');
      }
      await this.reminderService.setFollowUpForExistingEmail(userId, tenantId, messageId, reminderAfer);

      // Set flag on the email message in Outlook
      try {
        const dueDateTime = this.reminderService.parseReminderString(reminderAfer);

        if (dueDateTime) {
          const isoDueDate =
            dueDateTime instanceof Date ? dueDateTime.toISOString().replace(/\.\d{3}Z$/, 'Z') : dueDateTime;

          await graphClient.api(`/me/messages/${messageId}`).patch({
            flag: {
              flagStatus: 'flagged',
              dueDateTime: {
                dateTime: isoDueDate,
                timeZone: 'UTC',
              },
            },
          });
        }
      } catch (error) {
        this.logger.error('Failed to set flag on email for follow-up via MS Graph', error);
        this.logger.debug(error);
      }
    } catch (error) {
      this.logger.error('Failed to set follow-up', error);
      this.logger.debug(error);

      // throw new BadRequestException('Failed to set follow-up reminder');
      throw new BadRequestException(error.message || 'Failed to set follow-up reminder');
    }
  }

  /**
   * Link conversation to project
   */
  async linkConversationToProject(projectId: string, conversationId: string, userId: string): Promise<void> {
    // Verify conversation exists in user's mailbox
    await this.getConversation(userId, conversationId);

    // Store link in database
    await this.db.insert(projectEmails).values({
      projectId,
      conversationId,
      subjectSnapshot: '', // Could fetch from conversation
      linkedBy: userId,
      linkedAt: new Date(),
    });
  }

  /**
   * Unlink conversation from project
   */
  async unlinkConversationFromProject(projectId: string, conversationId: string): Promise<void> {
    await this.db
      .update(projectEmails)
      .set({ deletedAt: new Date() })
      .where(and(eq(projectEmails.projectId, projectId), eq(projectEmails.conversationId, conversationId)));
  }

  /**
   * Link message to task
   */
  async linkMessageToTask(taskId: string, messageId: string, userId: string): Promise<void> {
    // Verify message exists in user's mailbox
    await this.getMessage(userId, messageId);

    // Store link in database
    await this.db.insert(taskEmails).values({
      taskId,
      messageId,
      subjectSnapshot: '', // Could fetch from message
      linkedBy: userId,
      linkedAt: new Date(),
    });
  }

  /**
   * Unlink message from task
   */
  async unlinkMessageFromTask(taskId: string, messageId: string): Promise<void> {
    await this.db
      .update(taskEmails)
      .set({ deletedAt: new Date() })
      .where(and(eq(taskEmails.taskId, taskId), eq(taskEmails.messageId, messageId)));
  }

  /**
   * Link email to project (internal helper for sendEmail)
   * Skips verification for performance, handles duplicates gracefully
   */
  private async linkEmailToProject(
    projectId: string,
    conversationId: string,
    subject: string,
    userId: string,
  ): Promise<void> {
    try {
      const decodedConvId = decodeURIComponent(conversationId);

      // Check if already linked to avoid duplicates
      const existing = await this.db
        .select()
        .from(projectEmails)
        .where(
          and(
            eq(projectEmails.projectId, projectId),
            eq(projectEmails.conversationId, decodedConvId),
            isNull(projectEmails.deletedAt),
          ),
        )
        .limit(1);

      if (existing.length > 0) {
        this.logger.debug(`Conversation ${decodedConvId} already linked to project ${projectId}`);
        return;
      }

      // Insert link
      await this.db.insert(projectEmails).values({
        projectId,
        conversationId: decodedConvId,
        subjectSnapshot: subject,
        linkedBy: userId,
        linkedAt: new Date(),
      });
    } catch (error) {
      this.logger.error(`Failed to link conversation to project`, error);
      throw error;
    }
  }

  /**
   * Link email to task (internal helper for sendEmail)
   * Skips verification for performance, handles duplicates gracefully
   */
  private async linkEmailToTask(taskId: string, messageId: string, subject: string, userId: string): Promise<void> {
    try {
      const decodedMsgId = decodeURIComponent(messageId);

      // Check if already linked to avoid duplicates
      const existing = await this.db
        .select()
        .from(taskEmails)
        .where(and(eq(taskEmails.taskId, taskId), eq(taskEmails.messageId, decodedMsgId), isNull(taskEmails.deletedAt)))
        .limit(1);

      if (existing.length > 0) {
        this.logger.debug(`Message ${decodedMsgId} already linked to task ${taskId}`);
        return;
      }

      // Insert link
      await this.db.insert(taskEmails).values({
        taskId,
        messageId: decodedMsgId,
        subjectSnapshot: subject,
        linkedBy: userId,
        linkedAt: new Date(),
      });
    } catch (error) {
      this.logger.error(`Failed to link message to task`, error);
      throw error;
    }
  }

  /**
   * Map Graph API message to DTO
   */
  private mapGraphMessageToDto(graphMessage: any, includeBody: boolean = false): EmailMessageDto {
    const mapRecipient = (recipient: any): EmailRecipientDto => ({
      email: recipient.emailAddress.address,
      name: recipient.emailAddress.name,
    });

    return {
      id: graphMessage.id,
      conversationId: graphMessage.conversationId,
      subject: graphMessage.subject,
      from: mapRecipient(graphMessage.from),
      toRecipients: (graphMessage.toRecipients || []).map(mapRecipient),
      ccRecipients: (graphMessage.ccRecipients || []).map(mapRecipient),
      bccRecipients: (graphMessage.bccRecipients || []).map(mapRecipient),
      bodyPreview: graphMessage.bodyPreview,
      body: includeBody && graphMessage.body ? graphMessage.body : undefined,
      isRead: graphMessage.isRead,
      isDraft: graphMessage.isDraft,
      hasAttachments: graphMessage.hasAttachments,
      attachments:
        graphMessage.attachments?.map((att: any) => ({
          id: att.id,
          name: att.name,
          contentType: att.contentType,
          size: att.size,
          isInline: att.isInline,
        })) || [],
      importance: graphMessage.importance,
      receivedDateTime: new Date(graphMessage.receivedDateTime),
      sentDateTime: new Date(graphMessage.sentDateTime),
      flag: graphMessage.flag,
    };
  }
}
