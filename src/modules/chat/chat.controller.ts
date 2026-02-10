import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ChatService } from './chat.service';
import { ChatGateway } from './chat.gateway';
import { CreateChatDto } from './dto/create-chat.dto';
import { SendMessageDto } from './dto/send-message.dto';
import { ChatQueryDto } from './dto/chat-query.dto';
import { MessageQueryDto } from './dto/message-query.dto';
import { AddParticipantsDto } from './dto/add-participants.dto';
import { UpdateMessageDto } from './dto/update-message.dto';
import { UpdateChatDto } from './dto/update-chat.dto';
import { ChatResponseDto } from './dto/chat-response.dto';
import { MessageResponseDto } from './dto/message-response.dto';
import { CurrentTenant, CurrentUser, type JwtPayload } from '../../common/decorators';

/**
 * Chat Controller
 * Handles HTTP requests for chat and messaging
 * All endpoints are tenant-scoped via JWT token
 */
@ApiTags('Chat')
@ApiBearerAuth()
@Controller('chats')
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
    private readonly chatGateway: ChatGateway,
  ) {}

  /**
   * Create a new chat
   */
  @Post()
  @ApiOperation({
    summary: 'Create a new chat',
    description: 'Create a new direct or group chat. Direct chats prevent duplicates automatically.',
  })
  @ApiResponse({
    status: 201,
    description: 'Chat created successfully',
    type: ChatResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input (e.g., wrong participant count, missing group name)' })
  async createChat(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() createDto: CreateChatDto,
  ): Promise<ChatResponseDto> {
    return this.chatService.createChat(tenantId, user.id, createDto);
  }

  /**
   * Get total unread message count for the current user
   */
  @Get('unread-count')
  @ApiOperation({
    summary: 'Get total unread message count',
    description: 'Get the total number of unread messages across all chats for the current user',
  })
  @ApiResponse({
    status: 200,
    description: 'Total unread count retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        totalUnreadCount: { type: 'number', example: 42 },
      },
    },
  })
  async getTotalUnreadCount(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<{ totalUnreadCount: number }> {
    return this.chatService.getTotalUnreadCount(user.id, tenantId);
  }

  /**
   * Get all chats for the current user
   */
  @Get()
  @ApiOperation({
    summary: 'Get all chats',
    description: 'Retrieve all chats where the current user is a participant, with pagination and search',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (default: 1)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Items per page (default: 20, max: 100)' })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Search chats by name, description, participant name, or participant email',
  })
  @ApiResponse({
    status: 200,
    description: 'Chats retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        chats: { type: 'array', items: { $ref: '#/components/schemas/ChatResponseDto' } },
        total: { type: 'number' },
        page: { type: 'number' },
        limit: { type: 'number' },
      },
    },
  })
  async listChats(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: ChatQueryDto,
  ): Promise<{ chats: ChatResponseDto[]; total: number; page: number; limit: number }> {
    return this.chatService.listChats(user.id, tenantId, query);
  }

  /**
   * Get or create a direct chat with another user
   */
  @Post('direct/:participantId')
  @ApiOperation({
    summary: 'Get or create direct chat',
    description: 'Get existing or automatically create a direct chat with another user',
  })
  @ApiParam({ name: 'participantId', description: "Other user's UUID" })
  @ApiResponse({
    status: 200,
    description: 'Direct chat retrieved or created successfully',
    type: ChatResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Cannot create direct chat with yourself' })
  async getOrCreateDirectChat(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('participantId', ParseUUIDPipe) participantId: string,
  ): Promise<ChatResponseDto> {
    return this.chatService.getOrCreateDirectChat(tenantId, user.id, participantId);
  }

  /**
   * Get a single chat by ID
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get chat by ID',
    description: 'Retrieve a single chat with participants and unread count',
  })
  @ApiParam({ name: 'id', description: 'Chat UUID' })
  @ApiResponse({
    status: 200,
    description: 'Chat retrieved successfully',
    type: ChatResponseDto,
  })
  @ApiResponse({ status: 403, description: 'Not a participant of this chat' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async getChat(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) chatId: string,
  ): Promise<ChatResponseDto> {
    return this.chatService.getChatById(chatId, user.id, tenantId);
  }

  /**
   * Update group chat details
   */
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update group chat details',
    description: 'Update group chat name, avatar, or description (admin only)',
  })
  @ApiParam({ name: 'id', description: 'Chat UUID' })
  @ApiResponse({
    status: 200,
    description: 'Chat updated successfully',
    type: ChatResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Only group chats can be updated' })
  @ApiResponse({ status: 403, description: 'Not authorized (only admins can update)' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async updateChat(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) chatId: string,
    @Body() dto: UpdateChatDto,
  ): Promise<ChatResponseDto> {
    return this.chatService.updateChat(chatId, user.id, tenantId, dto);
  }

  /**
   * Get messages for a chat
   */
  @Get(':id/messages')
  @ApiOperation({
    summary: 'Get messages for a chat',
    description: 'Retrieve paginated messages for a chat (newest first)',
  })
  @ApiParam({ name: 'id', description: 'Chat UUID' })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (default: 1)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Messages per page (default: 50, max: 100)' })
  @ApiResponse({
    status: 200,
    description: 'Messages retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        messages: { type: 'array', items: { $ref: '#/components/schemas/MessageResponseDto' } },
        total: { type: 'number' },
        page: { type: 'number' },
        limit: { type: 'number' },
      },
    },
  })
  @ApiResponse({ status: 403, description: 'Not a participant of this chat' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async getMessages(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) chatId: string,
    @Query() query: MessageQueryDto,
  ): Promise<{ messages: MessageResponseDto[]; total: number; page: number; limit: number }> {
    const result = await this.chatService.getMessages(chatId, user.id, tenantId, query);

    // Fallback: Auto-mark as delivered for any messages not yet delivered to this user
    // This handles cases where user was offline when messages were sent
    const undeliveredMessages = result.messages.filter(
      (msg) => msg.senderId !== user.id && !msg.deliveredTo?.includes(user.id),
    );

    if (undeliveredMessages.length > 0) {
      // Mark as delivered in background (don't wait)
      Promise.all(
        undeliveredMessages.map((msg) => this.chatService.markAsDelivered(msg.id, user.id, tenantId).catch(() => {})),
      ).catch(() => {});
    }

    return result;
  }

  /**
   * Add participants to a group chat
   */
  @Post(':id/participants')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Add participants to group chat',
    description: 'Add new participants to a group chat (admin only)',
  })
  @ApiParam({ name: 'id', description: 'Chat UUID' })
  @ApiResponse({
    status: 200,
    description: 'Participants added successfully',
  })
  @ApiResponse({ status: 400, description: 'Cannot add participants to direct chats or users already participants' })
  @ApiResponse({ status: 403, description: 'Not authorized (only admins can add participants)' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async addParticipants(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) chatId: string,
    @Body() dto: AddParticipantsDto,
  ): Promise<{ message: string }> {
    await this.chatService.addParticipants(chatId, dto.userIds, user.id, tenantId);
    return { message: 'Participants added successfully' };
  }

  /**
   * Remove a participant from a group chat
   */
  @Delete(':id/participants/:userId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remove participant from group chat',
    description: 'Remove a participant from a group chat (admin only, or users can remove themselves)',
  })
  @ApiParam({ name: 'id', description: 'Chat UUID' })
  @ApiParam({ name: 'userId', description: 'User UUID to remove' })
  @ApiResponse({
    status: 200,
    description: 'Participant removed successfully',
  })
  @ApiResponse({ status: 400, description: 'Cannot remove participants from direct chats' })
  @ApiResponse({ status: 403, description: 'Not authorized (only admins can remove others)' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async removeParticipant(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) chatId: string,
    @Param('userId', ParseUUIDPipe) userIdToRemove: string,
  ): Promise<{ message: string }> {
    await this.chatService.removeParticipant(chatId, userIdToRemove, user.id, tenantId);
    return { message: 'Participant removed successfully' };
  }

  /**
   * Mark all messages in a chat as read
   */
  @Post(':id/read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark all messages as read',
    description: 'Mark all messages in a chat as read for the current user',
  })
  @ApiParam({ name: 'id', description: 'Chat UUID' })
  @ApiResponse({
    status: 200,
    description: 'All messages marked as read',
  })
  @ApiResponse({ status: 403, description: 'Not a participant of this chat' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async markAllAsRead(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) chatId: string,
  ): Promise<{ message: string }> {
    await this.chatService.markAllAsRead(chatId, user.id, tenantId);
    return { message: 'All messages marked as read' };
  }

  /**
   * Update a message (edit)
   */
  @Patch(':id/messages/:messageId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Edit a message',
    description: 'Edit a message (only the sender can edit)',
  })
  @ApiParam({ name: 'id', description: 'Chat UUID' })
  @ApiParam({ name: 'messageId', description: 'Message UUID' })
  @ApiResponse({
    status: 200,
    description: 'Message updated successfully',
    type: MessageResponseDto,
  })
  @ApiResponse({ status: 403, description: 'Not authorized (only sender can edit)' })
  @ApiResponse({ status: 404, description: 'Message not found' })
  async updateMessage(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() dto: UpdateMessageDto,
  ): Promise<MessageResponseDto> {
    const updatedMessage = await this.chatService.updateMessage(messageId, user.id, tenantId, dto);

    // Broadcast update to all participants in the chat
    await this.chatGateway.broadcastMessageUpdate(chatId, updatedMessage);

    return updatedMessage;
  }

  /**
   * Delete a message (soft delete)
   */
  @Delete(':id/messages/:messageId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a message',
    description: 'Soft delete a message (only the sender can delete)',
  })
  @ApiParam({ name: 'id', description: 'Chat UUID' })
  @ApiParam({ name: 'messageId', description: 'Message UUID' })
  @ApiResponse({
    status: 204,
    description: 'Message deleted successfully',
  })
  @ApiResponse({ status: 403, description: 'Not authorized (only sender can delete)' })
  @ApiResponse({ status: 404, description: 'Message not found' })
  async deleteMessage(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
  ): Promise<void> {
    await this.chatService.deleteMessage(messageId, user.id, tenantId);

    // Broadcast deletion to all participants in the chat
    await this.chatGateway.broadcastMessageDelete(chatId, messageId);
  }

  /**
   * Leave a chat conversation
   * - Direct chats: Will auto-rejoin when either participant sends a message
   * - Group chats: Admin must add user back to rejoin
   */
  @Post(':id/leave')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Leave a chat',
    description:
      'Leave a chat (hides from list). Direct chats auto-rejoin on message. Group chats require admin to add back.',
  })
  @ApiParam({ name: 'id', description: 'Chat UUID' })
  @ApiResponse({
    status: 200,
    description: 'Successfully left the chat',
  })
  @ApiResponse({ status: 403, description: 'Not a participant of this chat' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async leaveChat(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) chatId: string,
  ): Promise<{ message: string }> {
    await this.chatService.leaveChat(chatId, user.id, tenantId);
    return { message: 'Successfully left the chat' };
  }

  /**
   * COMMENTED OUT - FOR FUTURE USE
   * Delete a chat permanently (will be implemented with deletedAt column)
   */
  // @Delete(':id')
  // @HttpCode(HttpStatus.NO_CONTENT)
  // @ApiOperation({
  //   summary: 'Delete a chat permanently',
  //   description: 'Permanently delete a chat for current user (prevents auto-rejoin)',
  // })
  // @ApiParam({ name: 'id', description: 'Chat UUID' })
  // @ApiResponse({
  //   status: 204,
  //   description: 'Chat deleted permanently',
  // })
  // @ApiResponse({ status: 403, description: 'Not a participant of this chat' })
  // async deleteChat(
  //   @CurrentTenant() tenantId: string,
  //   @CurrentUser() user: JwtPayload,
  //   @Param('id', ParseUUIDPipe) chatId: string,
  // ): Promise<void> {
  //   await this.chatService.deleteChat(chatId, user.id, tenantId);
  // }
}
