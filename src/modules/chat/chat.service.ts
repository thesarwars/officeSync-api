import { Injectable, Logger, Inject, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { and, eq, isNull, desc, sql, inArray, or, ilike, gt, not } from 'drizzle-orm';
import { DRIZZLE_CLIENT, type Database } from '../../core/db';
import { chats, chatParticipants, chatMessages } from './schema/chat.schema';
import { users } from '../user/schema/user.schema';
import { CreateChatDto } from './dto/create-chat.dto';
import { SendMessageDto } from './dto/send-message.dto';
import { ChatQueryDto } from './dto/chat-query.dto';
import { MessageQueryDto } from './dto/message-query.dto';
import { ChatResponseDto, ChatParticipantDto, LastMessageDto } from './dto/chat-response.dto';
import { MessageResponseDto } from './dto/message-response.dto';
import { UpdateMessageDto } from './dto/update-message.dto';
import { EntitlementsService } from '../billing/entitlements.service';
import { historyCutoff } from '../billing/history-cutoff.util';

/**
 * Chat Service
 * Handles all chat and messaging business logic
 */
@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * Create a new chat
   * - Validates participants
   * - Prevents duplicate direct chats
   * - Creates chat and participant records
   */
  async createChat(tenantId: string, createdBy: string, dto: CreateChatDto): Promise<ChatResponseDto> {
    // Add creator to participants if not already included
    const allParticipantIds = Array.from(new Set([createdBy, ...dto.participantIds]));

    // Validate minimum participants
    if (dto.type === 'direct' && allParticipantIds.length !== 2) {
      throw new BadRequestException('Direct chats must have exactly 2 participants');
    }

    if (dto.type === 'group' && allParticipantIds.length < 2) {
      throw new BadRequestException('Group chats must have at least 2 participants');
    }

    // Validate group name for group chats
    if (dto.type === 'group' && !dto.name) {
      throw new BadRequestException('Group chats must have a name');
    }

    // Check if direct chat already exists between these two users
    if (dto.type === 'direct') {
      const existingChat = await this.findExistingDirectChat(tenantId, allParticipantIds);
      if (existingChat) {
        this.logger.log(`Direct chat already exists between users: ${allParticipantIds.join(', ')}`);
        return this.getChatById(existingChat.id, createdBy, tenantId);
      }
    }

    // Validate scope if scoped chat
    if (['project', 'task', 'team'].includes(dto.scopeType) && !dto.scopeId) {
      throw new BadRequestException(`scopeId is required for ${dto.scopeType} chats`);
    }

    // Create chat
    const [chat] = await this.db
      .insert(chats)
      .values({
        tenantId,
        type: dto.type,
        scopeType: dto.scopeType,
        scopeId: dto.scopeId || null,
        createdBy,
        name: dto.name || null,
        avatar: dto.avatar || null,
        description: dto.description || null,
      })
      .returning();

    // Create participant records
    const participantRecords = allParticipantIds.map((userId, index) => ({
      chatId: chat.id,
      userId,
      isAdmin: index === 0 || userId === createdBy, // Creator is admin for group chats
    }));

    await this.db.insert(chatParticipants).values(participantRecords);

    this.logger.log(`Chat created: ${chat.id} (type: ${chat.type}, participants: ${allParticipantIds.length})`);

    return this.getChatById(chat.id, createdBy, tenantId);
  }

  /**
   * Find existing direct chat between two users
   */
  private async findExistingDirectChat(tenantId: string, participantIds: string[]): Promise<{ id: string } | null> {
    // Query to find direct chat where both users are participants
    const result = await this.db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
      .where(
        and(
          eq(chats.tenantId, tenantId),
          eq(chats.type, 'direct'),
          isNull(chats.deletedAt),
          inArray(chatParticipants.userId, participantIds),
        ),
      )
      .groupBy(chatParticipants.chatId)
      .having(sql`count(distinct ${chatParticipants.userId}) = 2`);

    return result.length > 0 ? { id: result[0].chatId } : null;
  }

  /**
   * Get chat by ID with participant check
   */
  async getChatById(chatId: string, userId: string, tenantId: string): Promise<ChatResponseDto> {
    // Verify participant
    const isParticipant = await this.verifyParticipant(chatId, userId, tenantId);
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Get chat details
    const chat = await this.db.query.chats.findFirst({
      where: and(eq(chats.id, chatId), eq(chats.tenantId, tenantId), isNull(chats.deletedAt)),
    });

    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    // Get ALL participants with user details (including those who left)
    const participantsList = await this.db
      .select({
        userId: chatParticipants.userId,
        isMuted: chatParticipants.isMuted,
        isPinned: chatParticipants.isPinned,
        isArchived: chatParticipants.isArchived,
        isAdmin: chatParticipants.isAdmin,
        lastReadAt: chatParticipants.lastReadAt,
        joinedAt: chatParticipants.joinedAt,
        leftAt: chatParticipants.leftAt,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
      })
      .from(chatParticipants)
      .innerJoin(users, eq(users.id, chatParticipants.userId))
      .where(eq(chatParticipants.chatId, chatId));

    // Get current user's participant record for unread count
    const currentUserParticipant = participantsList.find((p) => p.userId === userId);

    // Calculate unread count
    let unreadCount = 0;
    if (currentUserParticipant?.lastReadAt) {
      const [result] = await this.db
        .select({ count: sql<number>`count(*)` })
        .from(chatMessages)
        .where(
          and(
            eq(chatMessages.chatId, chatId),
            gt(chatMessages.createdAt, currentUserParticipant.lastReadAt),
            isNull(chatMessages.deletedAt),
          ),
        );
      unreadCount = Number(result?.count || 0);
    } else {
      // If never read, count all messages
      const [result] = await this.db
        .select({ count: sql<number>`count(*)` })
        .from(chatMessages)
        .where(and(eq(chatMessages.chatId, chatId), isNull(chatMessages.deletedAt)));
      unreadCount = Number(result?.count || 0);
    }

    // Get last message if exists
    let lastMessage: LastMessageDto | null = null;
    if (
      chat.lastMessageAt &&
      chat.lastMessagePreview !== null &&
      chat.lastMessagePreview !== undefined &&
      chat.lastMessageSenderId
    ) {
      const [sender] = await this.db
        .select({ displayName: users.displayName })
        .from(users)
        .where(eq(users.id, chat.lastMessageSenderId))
        .limit(1);

      // Find the actual last message to get its ID
      const [lastMsg] = await this.db
        .select({ id: chatMessages.id })
        .from(chatMessages)
        .where(and(eq(chatMessages.chatId, chatId), isNull(chatMessages.deletedAt)))
        .orderBy(desc(chatMessages.createdAt))
        .limit(1);

      if (lastMsg) {
        lastMessage = {
          id: lastMsg.id,
          body: chat.lastMessagePreview,
          senderId: chat.lastMessageSenderId,
          senderName: sender?.displayName || 'Unknown',
          createdAt: chat.lastMessageAt.toISOString(),
        };
      }
    }

    // Map participants to DTO (frontend will handle "(Left)" display)
    const participantDtos: ChatParticipantDto[] = participantsList.map((p) => ({
      id: p.userId,
      displayName: p.displayName,
      email: p.email,
      avatarUrl: p.avatarUrl,
      isMuted: p.isMuted,
      isPinned: p.isPinned,
      isArchived: p.isArchived,
      isAdmin: p.isAdmin,
      lastReadAt: p.lastReadAt?.toISOString() || null,
      joinedAt: p.joinedAt.toISOString(),
      leftAt: p.leftAt?.toISOString() || null,
    }));

    // Compute displayName and displayAvatar based on chat type
    let displayName: string;
    let displayAvatar: string | null = null;

    if (chat.type === 'direct') {
      // For direct chats, use the OTHER participant's name and avatar
      const otherParticipant = participantsList.find((p) => p.userId !== userId);
      displayName = otherParticipant?.displayName || 'Unknown User';
      displayAvatar = otherParticipant?.avatarUrl || null;
    } else {
      // For group chats, use the stored name and avatar
      displayName = chat.name || 'Unnamed Group';
      displayAvatar = chat.avatar || null;
    }

    return {
      id: chat.id,
      tenantId: chat.tenantId,
      type: chat.type,
      scopeType: chat.scopeType,
      scopeId: chat.scopeId,
      createdBy: chat.createdBy,
      name: chat.name,
      avatar: chat.avatar,
      description: chat.description,
      displayName,
      displayAvatar,
      participants: participantDtos,
      lastMessage,
      unreadCount,
      createdAt: chat.createdAt.toISOString(),
      updatedAt: chat.updatedAt.toISOString(),
    };
  }

  /**
   * List chats for a user with pagination
   */
  async listChats(
    userId: string,
    tenantId: string,
    query: ChatQueryDto,
  ): Promise<{ chats: ChatResponseDto[]; total: number; page: number; limit: number }> {
    const { page = 1, limit = 20, search } = query;
    const offset = (page - 1) * limit;

    // Build where conditions
    const conditions = [eq(chatParticipants.userId, userId), isNull(chatParticipants.leftAt)];

    // If search is provided, find matching chats by participant names or emails
    let chatIdsFromParticipantSearch: string[] = [];
    if (search) {
      // First, get all chat IDs where the current user is a participant
      const userChatIds = await this.db
        .selectDistinct({ chatId: chatParticipants.chatId })
        .from(chatParticipants)
        .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
        .where(
          and(
            eq(chatParticipants.userId, userId),
            isNull(chatParticipants.leftAt),
            eq(chats.tenantId, tenantId),
            isNull(chats.deletedAt),
          ),
        );

      const userChatIdList = userChatIds.map((c) => c.chatId);

      // Only search within chats where the current user is a participant
      if (userChatIdList.length > 0) {
        const participantMatches = await this.db
          .selectDistinct({ chatId: chatParticipants.chatId })
          .from(chatParticipants)
          .innerJoin(users, eq(users.id, chatParticipants.userId))
          .where(
            and(
              inArray(chatParticipants.chatId, userChatIdList),
              isNull(chatParticipants.leftAt),
              or(ilike(users.displayName, `%${search}%`), ilike(users.email, `%${search}%`)),
            ),
          );

        chatIdsFromParticipantSearch = participantMatches.map((m) => m.chatId);
      }
    }

    // Build search condition: match chat name, description, OR participant names
    let searchCondition: any = undefined;
    if (search) {
      const nameDescConditions = or(ilike(chats.name, `%${search}%`), ilike(chats.description, `%${search}%`));

      // If we found chats with matching participants, include them
      if (chatIdsFromParticipantSearch.length > 0) {
        searchCondition = or(nameDescConditions, inArray(chats.id, chatIdsFromParticipantSearch));
      } else {
        searchCondition = nameDescConditions;
      }
    }

    // Join with chats table for search and tenant filtering
    const chatsList = await this.db
      .select({
        chatId: chatParticipants.chatId,
      })
      .from(chatParticipants)
      .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
      .where(and(...conditions, eq(chats.tenantId, tenantId), isNull(chats.deletedAt), searchCondition))
      .orderBy(desc(chats.lastMessageAt))
      .limit(limit)
      .offset(offset);

    // Get full chat details for each chat
    const chatPromises = chatsList.map((c) => this.getChatById(c.chatId, userId, tenantId));
    const chatsData = await Promise.all(chatPromises);

    // Get total count (using same search logic)
    const [totalResult] = await this.db
      .select({ count: sql<number>`count(distinct ${chatParticipants.chatId})` })
      .from(chatParticipants)
      .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
      .where(and(...conditions, eq(chats.tenantId, tenantId), isNull(chats.deletedAt), searchCondition));

    const total = Number(totalResult?.count || 0);

    return {
      chats: chatsData,
      total,
      page,
      limit,
    };
  }

  /**
   * Send a message in a chat
   * Auto-rejoins the other participant if this is a direct chat and they've left
   */
  async sendMessage(
    chatId: string,
    senderId: string,
    tenantId: string,
    dto: SendMessageDto,
  ): Promise<MessageResponseDto> {
    // Verify participant
    const isParticipant = await this.verifyParticipant(chatId, senderId, tenantId);
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Auto-rejoin logic for direct chats only
    const chat = await this.db.query.chats.findFirst({
      where: and(eq(chats.id, chatId), isNull(chats.deletedAt)),
    });

    if (chat?.type === 'direct') {
      // Check if the other participant has left and auto-rejoin them
      const allParticipants = await this.db.query.chatParticipants.findMany({
        where: eq(chatParticipants.chatId, chatId),
      });

      for (const participant of allParticipants) {
        if (participant.userId !== senderId && participant.leftAt) {
          // Rejoin the other participant
          await this.db
            .update(chatParticipants)
            .set({ leftAt: null })
            .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, participant.userId)));

          this.logger.log(`Auto-rejoined user ${participant.userId} to direct chat ${chatId} (message sent)`);
        }
      }
    }

    // Check for duplicate message if clientId provided
    if (dto.clientId) {
      const existing = await this.db.query.chatMessages.findFirst({
        where: and(eq(chatMessages.clientId, dto.clientId), eq(chatMessages.chatId, chatId)),
      });

      if (existing) {
        this.logger.warn(`Duplicate message detected with clientId: ${dto.clientId}`);
        return this.getMessageById(existing.id, senderId, tenantId);
      }
    }

    // Validate reply-to message if provided
    if (dto.replyToMessageId) {
      const replyToMessage = await this.db.query.chatMessages.findFirst({
        where: and(eq(chatMessages.id, dto.replyToMessageId), eq(chatMessages.chatId, chatId)),
      });

      if (!replyToMessage) {
        throw new BadRequestException('Reply-to message not found in this chat');
      }
    }

    // Normalize body — allow empty for file-only messages
    const body = dto.body || '';

    // Reject messages with no body AND no attachments
    if (!body && (!dto.attachments || dto.attachments.length === 0)) {
      throw new BadRequestException('Message must have either body text or attachments');
    }

    // Create message
    const messageResult = await this.db
      .insert(chatMessages)
      .values({
        chatId,
        senderId,
        body,
        attachments: dto.attachments || [],
        clientId: dto.clientId || null,
        replyToMessageId: dto.replyToMessageId || null,
      })
      .returning();

    const message = messageResult[0];

    // Update chat's last message info
    let preview: string;
    if (!body && dto.attachments?.length) {
      preview = '📎 Sent an attachment';
    } else {
      preview = body.length > 100 ? body.substring(0, 100) + '...' : body;
    }
    await this.db
      .update(chats)
      .set({
        lastMessageAt: message.createdAt,
        lastMessagePreview: preview,
        lastMessageSenderId: senderId,
        updatedAt: new Date(),
      })
      .where(eq(chats.id, chatId));

    this.logger.log(`Message sent: ${message.id} in chat ${chatId}`);

    return this.getMessageById(message.id, senderId, tenantId);
  }

  /**
   * Get message by ID
   */
  private async getMessageById(messageId: string, userId: string, tenantId: string): Promise<MessageResponseDto> {
    const message = await this.db.query.chatMessages.findFirst({
      where: and(eq(chatMessages.id, messageId), isNull(chatMessages.deletedAt)),
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    // Verify participant of chat
    const isParticipant = await this.verifyParticipant(message.chatId, userId, tenantId);
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Get sender details
    const [sender] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
      })
      .from(users)
      .where(eq(users.id, message.senderId))
      .limit(1);

    // Get reply-to message if exists
    let replyTo: MessageResponseDto | null = null;
    if (message.replyToMessageId) {
      try {
        replyTo = await this.getMessageById(message.replyToMessageId, userId, tenantId);
      } catch (error) {
        // Reply message might be deleted, ignore
        this.logger.warn(`Reply-to message not found: ${message.replyToMessageId}`);
      }
    }

    // Get read receipt info
    const readByUserIds = message.readBy || [];
    let readByUsers: Array<{ id: string; displayName: string }> = [];
    let isReadByAll = false;

    if (readByUserIds.length > 0) {
      // Fetch user details for those who read the message
      const readByUsersList = await this.db
        .select({
          id: users.id,
          displayName: users.displayName,
        })
        .from(users)
        .where(inArray(users.id, readByUserIds));

      readByUsers = readByUsersList;

      // Get total participant count (excluding sender)
      const [participantCount] = await this.db
        .select({ count: sql<number>`count(*)` })
        .from(chatParticipants)
        .where(and(eq(chatParticipants.chatId, message.chatId), isNull(chatParticipants.leftAt)));

      const totalParticipants = Number(participantCount?.count || 0);
      // Message is read by all if everyone except sender has read it
      isReadByAll = readByUserIds.length >= totalParticipants - 1;
    }

    return {
      id: message.id,
      chatId: message.chatId,
      senderId: message.senderId,
      sender: {
        id: sender.id,
        displayName: sender.displayName,
        email: sender.email,
        avatarUrl: sender.avatarUrl,
      },
      body: message.body,
      attachments: message.attachments || [],
      deliveredTo: message.deliveredTo || [],
      readBy: message.readBy || [],
      readByInfo: {
        readByUsers,
        isReadByAll,
      },
      clientId: message.clientId,
      replyToMessageId: message.replyToMessageId,
      replyTo,
      isEdited: message.isEdited,
      editedAt: message.editedAt?.toISOString() || null,
      metadata: message.metadata,
      createdAt: message.createdAt.toISOString(),
      updatedAt: message.updatedAt.toISOString(),
    };
  }

  /**
   * Get messages for a chat with pagination
   */
  async getMessages(
    chatId: string,
    userId: string,
    tenantId: string,
    query: MessageQueryDto,
  ): Promise<{ messages: MessageResponseDto[]; total: number; page: number; limit: number }> {
    // Verify participant
    const isParticipant = await this.verifyParticipant(chatId, userId, tenantId);
    if (!isParticipant) {
      this.logger.warn(`User ${userId} is not a participant of chat ${chatId}`);
      throw new ForbiddenException('You are not a participant of this chat');
    }

    const { page = 1, limit = 50 } = query;
    const offset = (page - 1) * limit;

    // History window (EPIC-03): hide messages older than the plan's cutoff — both
    // the page and the total count, so pagination doesn't report hidden messages.
    const cutoff = await this.entitlements.getHistoryCutoff(tenantId);
    const messageWhere = and(
      eq(chatMessages.chatId, chatId),
      isNull(chatMessages.deletedAt),
      historyCutoff(chatMessages.createdAt, cutoff),
    );

    // Get messages (newest first)
    const messagesList = await this.db.query.chatMessages.findMany({
      where: messageWhere,
      orderBy: [desc(chatMessages.createdAt)],
      limit,
      offset,
    });

    this.logger.debug(
      `Found ${messagesList.length} messages in chat ${chatId} for user ${userId} (page: ${page}, total DB results: ${messagesList.length})`,
    );

    // Get full message details
    const messagePromises = messagesList.map((m) => this.getMessageById(m.id, userId, tenantId));
    const messagesData = await Promise.all(messagePromises);

    // Get total count (same history window as the list above)
    const [totalResult] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(chatMessages)
      .where(messageWhere);

    const total = Number(totalResult?.count || 0);

    this.logger.log(`Returning ${messagesData.length} messages out of ${total} total for chat ${chatId}`);

    return {
      messages: messagesData,
      total,
      page,
      limit,
    };
  }

  /**
   * Verify if user is a participant of a chat
   */
  async verifyParticipant(chatId: string, userId: string, tenantId: string): Promise<boolean> {
    const participant = await this.db.query.chatParticipants.findFirst({
      where: and(
        eq(chatParticipants.chatId, chatId),
        eq(chatParticipants.userId, userId),
        isNull(chatParticipants.leftAt),
      ),
    });

    if (!participant) {
      return false;
    }

    // Also verify chat belongs to tenant
    const chat = await this.db.query.chats.findFirst({
      where: and(eq(chats.id, chatId), eq(chats.tenantId, tenantId), isNull(chats.deletedAt)),
    });

    return !!chat;
  }

  /**
   * Add participants to a group chat
   */
  async addParticipants(chatId: string, userIds: string[], requestingUserId: string, tenantId: string): Promise<void> {
    // Verify requesting user is participant and admin
    const requestingParticipant = await this.db.query.chatParticipants.findFirst({
      where: and(
        eq(chatParticipants.chatId, chatId),
        eq(chatParticipants.userId, requestingUserId),
        isNull(chatParticipants.leftAt),
      ),
    });

    if (!requestingParticipant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Get chat details
    const chat = await this.db.query.chats.findFirst({
      where: and(eq(chats.id, chatId), eq(chats.tenantId, tenantId), isNull(chats.deletedAt)),
    });

    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    if (chat.type === 'direct') {
      throw new BadRequestException('Cannot add participants to direct chats');
    }

    if (!requestingParticipant.isAdmin) {
      throw new ForbiddenException('Only admins can add participants to group chats');
    }

    // Filter out users who are already participants
    const existingParticipants = await this.db
      .select({ userId: chatParticipants.userId })
      .from(chatParticipants)
      .where(and(eq(chatParticipants.chatId, chatId), isNull(chatParticipants.leftAt)));

    const existingUserIds = existingParticipants.map((p) => p.userId);
    const newUserIds = userIds.filter((id) => !existingUserIds.includes(id));

    if (newUserIds.length === 0) {
      throw new BadRequestException('All specified users are already participants');
    }

    // Add new participants
    const participantRecords = newUserIds.map((userId) => ({
      chatId,
      userId,
      isAdmin: false,
    }));

    await this.db.insert(chatParticipants).values(participantRecords);

    this.logger.log(`Added ${newUserIds.length} participants to chat ${chatId}`);
  }

  /**
   * Remove a participant from a group chat
   */
  async removeParticipant(
    chatId: string,
    userIdToRemove: string,
    requestingUserId: string,
    tenantId: string,
  ): Promise<void> {
    // Get chat details
    const chat = await this.db.query.chats.findFirst({
      where: and(eq(chats.id, chatId), eq(chats.tenantId, tenantId), isNull(chats.deletedAt)),
    });

    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    if (chat.type === 'direct') {
      throw new BadRequestException('Cannot remove participants from direct chats');
    }

    // Allow users to remove themselves
    if (userIdToRemove !== requestingUserId) {
      // Verify requesting user is admin
      const requestingParticipant = await this.db.query.chatParticipants.findFirst({
        where: and(
          eq(chatParticipants.chatId, chatId),
          eq(chatParticipants.userId, requestingUserId),
          isNull(chatParticipants.leftAt),
        ),
      });

      if (!requestingParticipant?.isAdmin) {
        throw new ForbiddenException('Only admins can remove other participants');
      }
    }

    // Mark participant as left
    await this.db
      .update(chatParticipants)
      .set({ leftAt: new Date() })
      .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userIdToRemove)));

    this.logger.log(`Removed participant ${userIdToRemove} from chat ${chatId}`);
  }

  /**
   * Mark message as delivered
   */
  async markAsDelivered(messageId: string, userId: string, tenantId: string): Promise<void> {
    const message = await this.db.query.chatMessages.findFirst({
      where: and(eq(chatMessages.id, messageId), isNull(chatMessages.deletedAt)),
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    // Verify participant
    const isParticipant = await this.verifyParticipant(message.chatId, userId, tenantId);
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Add user to deliveredTo if not already there
    const deliveredTo = message.deliveredTo || [];
    if (!deliveredTo.includes(userId)) {
      deliveredTo.push(userId);
      await this.db.update(chatMessages).set({ deliveredTo }).where(eq(chatMessages.id, messageId));
    }
  }

  /**
   * Mark message as read
   */
  async markAsRead(messageId: string, userId: string, tenantId: string): Promise<void> {
    const message = await this.db.query.chatMessages.findFirst({
      where: and(eq(chatMessages.id, messageId), isNull(chatMessages.deletedAt)),
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    // Verify participant
    const isParticipant = await this.verifyParticipant(message.chatId, userId, tenantId);
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Add user to readBy if not already there
    const readBy = message.readBy || [];
    if (!readBy.includes(userId)) {
      readBy.push(userId);
      await this.db.update(chatMessages).set({ readBy }).where(eq(chatMessages.id, messageId));

      // Update participant's lastReadAt
      await this.db
        .update(chatParticipants)
        .set({
          lastReadAt: new Date(),
          lastReadMessageId: messageId,
        })
        .where(and(eq(chatParticipants.chatId, message.chatId), eq(chatParticipants.userId, userId)));
    }
  }

  /**
   * Mark all messages in a chat as read
   */
  async markAllAsRead(chatId: string, userId: string, tenantId: string): Promise<void> {
    // Verify participant
    const isParticipant = await this.verifyParticipant(chatId, userId, tenantId);
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Get latest message
    const [latestMessage] = await this.db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(and(eq(chatMessages.chatId, chatId), isNull(chatMessages.deletedAt)))
      .orderBy(desc(chatMessages.createdAt))
      .limit(1);

    if (!latestMessage) {
      return; // No messages to mark as read
    }

    // Update all messages to include user in readBy
    await this.db.execute(sql`
      UPDATE chat_messages
      SET read_by = array_append(read_by, ${userId})
      WHERE chat_id = ${chatId}
        AND deleted_at IS NULL
        AND NOT (${userId} = ANY(read_by))
    `);

    // Update participant's lastReadAt
    await this.db
      .update(chatParticipants)
      .set({
        lastReadAt: new Date(),
        lastReadMessageId: latestMessage.id,
      })
      .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)));

    this.logger.log(`Marked all messages as read for user ${userId} in chat ${chatId}`);
  }

  /**
   * Update a message (edit)
   */
  async updateMessage(
    messageId: string,
    userId: string,
    tenantId: string,
    dto: UpdateMessageDto,
  ): Promise<MessageResponseDto> {
    const message = await this.db.query.chatMessages.findFirst({
      where: and(eq(chatMessages.id, messageId), isNull(chatMessages.deletedAt)),
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    // Verify sender
    if (message.senderId !== userId) {
      throw new ForbiddenException('You can only edit your own messages');
    }

    // Verify participant
    const isParticipant = await this.verifyParticipant(message.chatId, userId, tenantId);
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Update message
    await this.db
      .update(chatMessages)
      .set({
        body: dto.body,
        isEdited: true,
        editedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(chatMessages.id, messageId));

    // Check if this is the last message in the chat
    const [latestMessage] = await this.db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(and(eq(chatMessages.chatId, message.chatId), isNull(chatMessages.deletedAt)))
      .orderBy(desc(chatMessages.createdAt))
      .limit(1);

    // If the edited message is the last message, update chat's lastMessagePreview
    if (latestMessage && latestMessage.id === messageId) {
      const preview = dto.body.length > 100 ? dto.body.substring(0, 100) + '...' : dto.body;
      await this.db
        .update(chats)
        .set({
          lastMessagePreview: preview,
          updatedAt: new Date(),
        })
        .where(eq(chats.id, message.chatId));

      this.logger.log(`Updated lastMessage preview for chat ${message.chatId} after edit`);
    }

    this.logger.log(`Message edited: ${messageId}`);

    return this.getMessageById(messageId, userId, tenantId);
  }

  /**
   * Delete a message (soft delete)
   */
  async deleteMessage(messageId: string, userId: string, tenantId: string): Promise<void> {
    const message = await this.db.query.chatMessages.findFirst({
      where: and(eq(chatMessages.id, messageId), isNull(chatMessages.deletedAt)),
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    // Verify sender
    if (message.senderId !== userId) {
      throw new ForbiddenException('You can only delete your own messages');
    }

    // Verify participant
    const isParticipant = await this.verifyParticipant(message.chatId, userId, tenantId);
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Soft delete message
    await this.db.update(chatMessages).set({ deletedAt: new Date() }).where(eq(chatMessages.id, messageId));

    // Update chat's lastMessage fields if the deleted message was the most recent
    const [nextLatest] = await this.db
      .select({
        id: chatMessages.id,
        body: chatMessages.body,
        senderId: chatMessages.senderId,
        createdAt: chatMessages.createdAt,
      })
      .from(chatMessages)
      .where(and(eq(chatMessages.chatId, message.chatId), isNull(chatMessages.deletedAt)))
      .orderBy(desc(chatMessages.createdAt))
      .limit(1);

    if (nextLatest) {
      // There's still a most recent message — update chat preview to it
      const preview = nextLatest.body.length > 100 ? nextLatest.body.substring(0, 100) + '...' : nextLatest.body;
      await this.db
        .update(chats)
        .set({
          lastMessageAt: nextLatest.createdAt,
          lastMessagePreview: preview,
          lastMessageSenderId: nextLatest.senderId,
          updatedAt: new Date(),
        })
        .where(eq(chats.id, message.chatId));
    } else {
      // No messages remain — clear the last message fields
      await this.db
        .update(chats)
        .set({
          lastMessageAt: null,
          lastMessagePreview: null,
          lastMessageSenderId: null,
          updatedAt: new Date(),
        })
        .where(eq(chats.id, message.chatId));
    }

    this.logger.log(`Message deleted: ${messageId}`);
  }

  /**
   * Get or create a direct chat with another user
   * If a direct chat already exists, return it; otherwise create a new one
   * Auto-rejoins if either participant has left (direct chats only)
   */
  async getOrCreateDirectChat(tenantId: string, userId: string, participantId: string): Promise<ChatResponseDto> {
    // Validate that users are different
    if (userId === participantId) {
      throw new BadRequestException('Cannot create a direct chat with yourself');
    }

    // Check if direct chat already exists
    const existingChat = await this.findExistingDirectChat(tenantId, [userId, participantId]);

    if (existingChat) {
      this.logger.log(`Direct chat already exists: ${existingChat.id}`);

      // Auto-rejoin: Check if either participant has left and rejoin them
      const participants = await this.db.query.chatParticipants.findMany({
        where: and(
          eq(chatParticipants.chatId, existingChat.id),
          inArray(chatParticipants.userId, [userId, participantId]),
        ),
      });

      // Rejoin any participant who has left
      for (const participant of participants) {
        if (participant.leftAt) {
          await this.db
            .update(chatParticipants)
            .set({ leftAt: null })
            .where(and(eq(chatParticipants.chatId, existingChat.id), eq(chatParticipants.userId, participant.userId)));

          this.logger.log(`Auto-rejoined user ${participant.userId} to direct chat ${existingChat.id}`);
        }
      }

      return this.getChatById(existingChat.id, userId, tenantId);
    }

    // Create new direct chat
    this.logger.log(`Creating new direct chat between ${userId} and ${participantId}`);
    return this.createChat(tenantId, userId, {
      type: 'direct',
      scopeType: 'direct',
      participantIds: [participantId],
    });
  }

  /**
   * Update group chat details (name, avatar, description)
   * Only admins can update group chats
   */
  async updateChat(
    chatId: string,
    userId: string,
    tenantId: string,
    updates: { name?: string; avatar?: string; description?: string },
  ): Promise<ChatResponseDto> {
    // Get chat details
    const chat = await this.db.query.chats.findFirst({
      where: and(eq(chats.id, chatId), eq(chats.tenantId, tenantId), isNull(chats.deletedAt)),
    });

    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    // Only group chats can be updated
    if (chat.type !== 'group') {
      throw new BadRequestException('Only group chats can be updated');
    }

    // Verify user is an admin participant
    const participant = await this.db.query.chatParticipants.findFirst({
      where: and(
        eq(chatParticipants.chatId, chatId),
        eq(chatParticipants.userId, userId),
        isNull(chatParticipants.leftAt),
      ),
    });

    if (!participant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    if (!participant.isAdmin) {
      throw new ForbiddenException('Only admins can update group chat details');
    }

    // Update chat
    const updateData: Partial<typeof chats.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (updates.name !== undefined) {
      updateData.name = updates.name;
    }
    if (updates.avatar !== undefined) {
      updateData.avatar = updates.avatar;
    }
    if (updates.description !== undefined) {
      updateData.description = updates.description;
    }

    await this.db.update(chats).set(updateData).where(eq(chats.id, chatId));

    this.logger.log(`Group chat updated: ${chatId}`);

    return this.getChatById(chatId, userId, tenantId);
  }

  /**
   * Leave a chat (hide it from the user's chat list)
   * - Direct chats: User can auto-rejoin when messaging again
   * - Group chats: User must be added back by admin
   * Other participants can still see and use the chat
   */
  async leaveChat(chatId: string, userId: string, tenantId: string): Promise<void> {
    // Verify participant
    const participant = await this.db.query.chatParticipants.findFirst({
      where: and(
        eq(chatParticipants.chatId, chatId),
        eq(chatParticipants.userId, userId),
        isNull(chatParticipants.leftAt), // Only active participants can leave
      ),
    });

    if (!participant) {
      throw new ForbiddenException('You are not a participant of this chat');
    }

    // Mark participant as left
    // Direct chats: Will auto-rejoin when user sends/receives message
    // Group chats: Admin must add user back
    await this.db
      .update(chatParticipants)
      .set({ leftAt: new Date() })
      .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)));

    this.logger.log(`🚪 User ${userId} left chat ${chatId}`);
  }

  /**
   * FUTURE: Delete a chat permanently for the current user
   * Will be implemented when we add deletedAt column to chat_participants
   * This would prevent auto-rejoin and force creating a new chat
   */
  // async deleteChat(chatId: string, userId: string, tenantId: string): Promise<void> {
  //   // To be implemented with deletedAt column
  //   // Sets deletedAt timestamp, creates new chat on next message attempt
  // }

  /**
   * Get total unread message count across all chats for a user
   * Used for showing global unread badge (e.g., in sidebar/header)
   */
  async getTotalUnreadCount(userId: string, tenantId: string): Promise<{ totalUnreadCount: number }> {
    // Get all active chats for the user
    const userChats = await this.db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
      .where(
        and(
          eq(chatParticipants.userId, userId),
          eq(chats.tenantId, tenantId),
          isNull(chatParticipants.leftAt),
          isNull(chats.deletedAt),
        ),
      );

    if (userChats.length === 0) {
      return { totalUnreadCount: 0 };
    }

    const chatIds = userChats.map((c) => c.chatId);

    // Count unread messages across all chats
    // A message is unread if:
    // 1. It's not deleted
    // 2. It's not sent by this user
    // 3. This user is not in the readBy array
    const [result] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(chatMessages)
      .where(
        and(
          inArray(chatMessages.chatId, chatIds),
          isNull(chatMessages.deletedAt),
          not(eq(chatMessages.senderId, userId)),
          sql`NOT (${userId} = ANY(${chatMessages.readBy}))`,
        ),
      );

    const totalUnreadCount = Number(result?.count || 0);

    this.logger.log(`Total unread count for user ${userId}: ${totalUnreadCount}`);

    return { totalUnreadCount };
  }
}
