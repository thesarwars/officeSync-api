import { Controller, Get, Post, Patch, Param, Query, Body, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { EmailService } from './email.service';
import { CurrentUser, CurrentTenant } from '../../common/decorators';
import type { UserPayload } from '../auth/dto/auth.dto';
import {
  EmailMessageDto,
  EmailConversationDto,
  EmailListResponseDto,
  ListMessagesQueryDto,
  SendEmailDto,
  ReplyEmailDto,
  ForwardEmailDto,
  SetFollowUpDto,
  MailFoldersDto,
  MarkMultipleEmailsDto,
  InboxUnreadCountDto,
} from './dto/email.dto';

/**
 * Email Controller
 * Handles Microsoft Outlook email operations
 *
 * Note: All endpoints require authentication and mail integration
 */
@ApiTags('Email')
@Controller('email')
@ApiBearerAuth()
export class EmailController {
  constructor(private readonly service: EmailService) {}

  /**
   * Get mail folders
   */
  @Get('folders')
  @ApiOperation({
    summary: 'Get mail folders',
    description: 'Retrieve all mail folders (inbox, sent, drafts, junk, etc.)',
  })
  @ApiResponse({
    status: 200,
    description: 'Mail folders retrieved successfully',
    type: MailFoldersDto,
  })
  async getMailFolders(@CurrentUser() user: UserPayload): Promise<MailFoldersDto> {
    return this.service.getMailFolders(user.id);
  }

  /**
   * Get inbox unread count
   */
  @Get('unread-count')
  @ApiOperation({
    summary: 'Get inbox unread count',
    description: 'Retrieve the number of unread emails in the inbox',
  })
  @ApiResponse({
    status: 200,
    description: 'Inbox unread count retrieved successfully',
    type: InboxUnreadCountDto,
  })
  async getInboxUnreadCount(@CurrentUser() user: UserPayload): Promise<InboxUnreadCountDto> {
    return this.service.getInboxUnreadCount(user.id);
  }

  /**
   * List messages
   */
  @Get('messages')
  @ApiOperation({
    summary: 'List email messages',
    description: 'List messages from a specific folder with optional filters',
  })
  @ApiResponse({
    status: 200,
    description: 'Messages retrieved successfully',
    type: EmailListResponseDto,
  })
  async listMessages(
    @CurrentUser() user: UserPayload,
    @Query() query: ListMessagesQueryDto,
  ): Promise<EmailListResponseDto> {
    return this.service.listMessages(user.id, query);
  }

  /**
   * Get single message
   */
  @Get('messages/:id')
  @ApiOperation({
    summary: 'Get single message',
    description: 'Retrieve a single email message by ID with full body content',
  })
  @ApiParam({ name: 'id', description: 'Message ID' })
  @ApiResponse({
    status: 200,
    description: 'Message retrieved successfully',
    type: EmailMessageDto,
  })
  async getMessage(@CurrentUser() user: UserPayload, @Param('id') messageId: string): Promise<EmailMessageDto> {
    return this.service.getMessage(user.id, messageId);
  }

  /**
   * Get conversation
   */
  @Get('conversations/:id')
  @ApiOperation({
    summary: 'Get email conversation',
    description: 'Retrieve all messages in a conversation thread',
  })
  @ApiParam({ name: 'id', description: 'Conversation ID' })
  @ApiResponse({
    status: 200,
    description: 'Conversation retrieved successfully',
    type: EmailConversationDto,
  })
  async getConversation(
    @CurrentUser() user: UserPayload,
    @Param('id') conversationId: string,
  ): Promise<EmailConversationDto> {
    return this.service.getConversation(user.id, conversationId);
  }

  /**
   * Send new email
   */
  @Post('messages')
  @ApiOperation({
    summary: 'Send new email',
    description: 'Send a new email message',
  })
  @ApiResponse({
    status: 201,
    description: 'Email sent successfully',
    type: EmailMessageDto,
  })
  async sendEmail(
    @CurrentUser() user: UserPayload,
    @CurrentTenant() tenantId: string,
    @Body() emailDto: SendEmailDto,
  ): Promise<EmailMessageDto> {
    return this.service.sendEmail(user.id, tenantId, emailDto);
  }

  /**
   * Reply to message
   */
  @Post('messages/:id/reply')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Reply to email',
    description: 'Reply or reply-all to an email message',
  })
  @ApiParam({ name: 'id', description: 'Message ID to reply to' })
  @ApiResponse({
    status: 204,
    description: 'Reply sent successfully',
  })
  async replyToEmail(
    @CurrentUser() user: UserPayload,
    @CurrentTenant() tenantId: string,
    @Param('id') messageId: string,
    @Body() replyDto: ReplyEmailDto,
  ): Promise<void> {
    return this.service.replyToEmail(user.id, tenantId, messageId, replyDto);
  }

  /**
   * Forward message
   */
  @Post('messages/:id/forward')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Forward email',
    description: 'Forward an email message to other recipients',
  })
  @ApiParam({ name: 'id', description: 'Message ID to forward' })
  @ApiResponse({
    status: 204,
    description: 'Email forwarded successfully',
  })
  async forwardEmail(
    @CurrentUser() user: UserPayload,
    @Param('id') messageId: string,
    @Body() forwardDto: ForwardEmailDto,
  ): Promise<void> {
    return this.service.forwardEmail(user.id, messageId, forwardDto);
  }

  /**
   * Set follow-up reminder
   */
  @Post('messages/:id/followup-reminder')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Set follow-up reminder',
    description: 'Set a follow-up flag and reminder for an email',
  })
  @ApiParam({ name: 'id', description: 'Message ID' })
  @ApiResponse({
    status: 204,
    description: 'Follow-up reminder set successfully',
  })
  async setFollowUp(
    @CurrentUser() user: UserPayload,
    @CurrentTenant() tenantId: string,
    @Param('id') messageId: string,
    @Body() followUpDto: SetFollowUpDto,
  ): Promise<void> {
    return this.service.setFollowUp(user.id, tenantId, messageId, followUpDto);
  }

  /**
   * Mark email as read
   */
  @Patch('messages/:id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mark email as read',
    description: 'Mark an email message as read',
  })
  @ApiParam({ name: 'id', description: 'Message ID' })
  @ApiResponse({
    status: 204,
    description: 'Email marked as read successfully',
  })
  async markAsRead(@CurrentUser() user: UserPayload, @Param('id') messageId: string): Promise<void> {
    return this.service.markEmailAsRead(user.id, messageId);
  }

  /**
   * Mark email as unread
   */
  @Patch('messages/:id/unread')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mark email as unread',
    description: 'Mark an email message as unread',
  })
  @ApiParam({ name: 'id', description: 'Message ID' })
  @ApiResponse({
    status: 204,
    description: 'Email marked as unread successfully',
  })
  async markAsUnread(@CurrentUser() user: UserPayload, @Param('id') messageId: string): Promise<void> {
    return this.service.markEmailAsUnread(user.id, messageId);
  }

  /**
   * Mark multiple emails as read (batch operation)
   */
  @Post('messages/mark-read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mark multiple emails as read',
    description: 'Mark multiple email messages as read in a single batch operation',
  })
  @ApiResponse({
    status: 204,
    description: 'Emails marked as read successfully',
  })
  async markMultipleAsRead(@CurrentUser() user: UserPayload, @Body() markDto: MarkMultipleEmailsDto): Promise<void> {
    return this.service.markMultipleEmailsAsRead(user.id, markDto.messageIds);
  }

  /**
   * Mark multiple emails as unread (batch operation)
   */
  @Post('messages/mark-unread')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mark multiple emails as unread',
    description: 'Mark multiple email messages as unread in a single batch operation',
  })
  @ApiResponse({
    status: 204,
    description: 'Emails marked as unread successfully',
  })
  async markMultipleAsUnread(@CurrentUser() user: UserPayload, @Body() markDto: MarkMultipleEmailsDto): Promise<void> {
    return this.service.markMultipleEmailsAsUnread(user.id, markDto.messageIds);
  }
}
