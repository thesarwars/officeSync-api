import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, IsArray, IsEmail, IsBoolean, IsNumber, IsEnum, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Email folder enum
 */
export enum EmailFolder {
  INBOX = 'inbox',
  SENT = 'sentitems',
  DRAFTS = 'drafts',
  JUNK = 'junkemail',
  DELETED = 'deleteditems',
}

/**
 * Email importance enum
 */
export enum EmailImportance {
  LOW = 'low',
  NORMAL = 'normal',
  HIGH = 'high',
}

/**
 * Email recipient DTO
 */
export class EmailRecipientDto {
  @ApiProperty()
  @IsEmail()
  email: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  name?: string;
}

/**
 * Email attachment DTO
 */
export class EmailAttachmentDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  contentType: string;

  @ApiProperty()
  size: number;

  @ApiPropertyOptional()
  isInline?: boolean;
}

/**
 * Set follow-up reminder DTO
 */
// export class SetFollowUpDto {
//   @ApiProperty()
//   @IsString()
//   dueDateTime: string; // ISO 8601 format

//   @ApiPropertyOptional()
//   @IsOptional()
//   @IsString()
//   reminderDateTime?: string; // ISO 8601 format
// }
export class SetFollowUpDto {
  // @ApiProperty()
  // @IsOptional()
  // @IsString()
  // dueDateTime: string; // ISO 8601 format

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  dueDateString?: string; // e.g. "3 days"

  @ApiPropertyOptional({
    description: 'Optional title for the reminder (defaults to "Email followup")',
  })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({
    description: 'Optional note for the reminder (defaults to email subject)',
  })
  @IsOptional()
  @IsString()
  note?: string;
}

/**
 * List messages query DTO
 */
export class ListMessagesQueryDto {
  @ApiPropertyOptional({ enum: EmailFolder, default: EmailFolder.INBOX })
  @IsOptional()
  @IsEnum(EmailFolder)
  folder?: EmailFolder;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  filter?: string;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  top?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  skip?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Boolean)
  unreadOnly?: boolean;
}

/**
 * Email message DTO
 */
export class EmailMessageDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  conversationId: string;

  @ApiProperty()
  subject: string;

  @ApiProperty()
  from: EmailRecipientDto;

  @ApiProperty({ type: [EmailRecipientDto] })
  toRecipients: EmailRecipientDto[];

  @ApiProperty({ type: [EmailRecipientDto] })
  ccRecipients: EmailRecipientDto[];

  @ApiProperty({ type: [EmailRecipientDto] })
  bccRecipients: EmailRecipientDto[];

  @ApiProperty()
  bodyPreview: string;

  @ApiPropertyOptional()
  body?: {
    contentType: string;
    content: string;
  };

  @ApiProperty()
  isRead: boolean;

  @ApiProperty()
  isDraft: boolean;

  @ApiProperty()
  hasAttachments: boolean;

  @ApiProperty({ type: [EmailAttachmentDto] })
  attachments: EmailAttachmentDto[];

  @ApiProperty({ enum: EmailImportance })
  importance: EmailImportance;

  @ApiProperty()
  receivedDateTime: Date;

  @ApiProperty()
  sentDateTime: Date;

  @ApiPropertyOptional()
  flag?: {
    flagStatus: string;
    dueDateTime?: Date;
  };

  @ApiPropertyOptional({
    description: 'Follow-up reminder associated with this message, if any',
  })
  reminder?: {
    id: string;
    title: string;
    note: string;
    triggerAt: Date;
    status: string;
    statusChangedAt?: Date;
  };
}

/**
 * Email conversation DTO
 */
export class EmailConversationDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  topic: string;

  @ApiProperty({ type: [EmailMessageDto] })
  messages: EmailMessageDto[];

  @ApiProperty()
  hasAttachments: boolean;

  @ApiProperty()
  lastDeliveredDateTime: Date;

  @ApiProperty()
  uniqueSenders: string[];

  @ApiProperty()
  preview: string;

  @ApiPropertyOptional({
    description: 'Follow-up reminder associated with this conversation, if any',
  })
  reminder?: {
    id: string;
    title: string;
    note: string;
    triggerAt: Date;
    status: string;
    statusChangedAt?: Date;
  };
}

/**
 * Send email DTO
 */
export class SendEmailDto {
  @ApiProperty({ type: [EmailRecipientDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmailRecipientDto)
  toRecipients: EmailRecipientDto[];

  @ApiPropertyOptional({ type: [EmailRecipientDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmailRecipientDto)
  ccRecipients?: EmailRecipientDto[];

  @ApiPropertyOptional({ type: [EmailRecipientDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmailRecipientDto)
  bccRecipients?: EmailRecipientDto[];

  @ApiProperty()
  @IsString()
  subject: string;

  @ApiProperty()
  @IsString()
  body: string;

  @ApiPropertyOptional({ default: 'HTML' })
  @IsOptional()
  @IsString()
  bodyType?: 'Text' | 'HTML';

  @ApiPropertyOptional({ enum: EmailImportance, default: EmailImportance.NORMAL })
  @IsOptional()
  @IsEnum(EmailImportance)
  importance?: EmailImportance;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  attachmentIds?: string[];

  @ApiPropertyOptional({ type: SetFollowUpDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SetFollowUpDto)
  followUpReminder?: SetFollowUpDto;

  @ApiPropertyOptional({ type: String, description: 'Project ID to link the email to' })
  @IsOptional()
  @IsString()
  projectId: string;

  @ApiPropertyOptional({ type: String, description: 'Task ID to link the email message to' })
  @IsOptional()
  @IsString()
  taskId: string;
}

/**
 * Reply to email DTO
 */
export class ReplyEmailDto {
  @ApiProperty()
  @IsString()
  body: string;

  @ApiPropertyOptional({ default: 'HTML' })
  @IsOptional()
  @IsString()
  bodyType?: 'Text' | 'HTML';

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  replyAll?: boolean;

  @ApiPropertyOptional({ type: [EmailRecipientDto], description: 'Additional recipients to add to the reply' })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmailRecipientDto)
  toRecipients?: EmailRecipientDto[];

  @ApiPropertyOptional({ type: [EmailRecipientDto], description: 'CC recipients to add to the reply' })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmailRecipientDto)
  ccRecipients?: EmailRecipientDto[];

  @ApiPropertyOptional({ type: [EmailRecipientDto], description: 'BCC recipients to add to the reply' })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmailRecipientDto)
  bccRecipients?: EmailRecipientDto[];

  @ApiPropertyOptional({ type: [String], description: 'File IDs from storage to attach to the reply' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  attachmentIds?: string[];

  @ApiPropertyOptional({ type: SetFollowUpDto, description: 'Set a follow-up reminder on the reply' })
  @IsOptional()
  @ValidateNested()
  @Type(() => SetFollowUpDto)
  followUpReminder?: SetFollowUpDto;

  @ApiPropertyOptional({ type: String, description: 'Task ID to link the reply message to' })
  @IsOptional()
  @IsString()
  taskId?: string;
}

/**
 * Forward email DTO
 */
export class ForwardEmailDto {
  @ApiProperty({ type: [EmailRecipientDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmailRecipientDto)
  toRecipients: EmailRecipientDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  comment?: string;
}

/**
 * Link email to project DTO
 */
export class LinkEmailToProjectDto {
  @ApiProperty()
  @IsString()
  projectId: string;

  @ApiProperty()
  @IsString()
  conversationId: string;
}

/**
 * Link message to task DTO
 */
export class LinkMessageToTaskDto {
  @ApiProperty()
  @IsString()
  taskId: string;

  @ApiProperty()
  @IsString()
  messageId: string;
}

/**
 * Mark multiple emails as read/unread DTO
 */
export class MarkMultipleEmailsDto {
  @ApiProperty({ type: [String], description: 'Array of message IDs to mark' })
  @IsArray()
  @IsString({ each: true })
  messageIds: string[];
}

/**
 * Mail folders response DTO
 */
export class MailFoldersDto {
  @ApiProperty({ type: [Object] })
  folders: Array<{
    id: string;
    displayName: string;
    parentFolderId: string;
    childFolderCount: number;
    unreadItemCount: number;
    totalItemCount: number;
  }>;
}

/**
 * Inbox unread count response DTO
 */
export class InboxUnreadCountDto {
  @ApiProperty({ description: 'Number of unread emails in inbox' })
  unreadCount: number;
}

/**
 * Email list response DTO
 */
export class EmailListResponseDto {
  @ApiProperty({ type: [EmailMessageDto] })
  messages: EmailMessageDto[];

  @ApiProperty()
  totalCount: number;

  @ApiPropertyOptional()
  nextLink?: string;
}
