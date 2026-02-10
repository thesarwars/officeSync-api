import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ChatUserDto } from './chat-response.dto';

/**
 * Read receipt information
 */
export class ReadReceiptInfoDto {
  @ApiProperty({ type: [ChatUserDto], description: 'Users who have read this message' })
  readByUsers: Array<{ id: string; displayName: string }>;

  @ApiProperty({ description: 'Whether all participants have read this message' })
  isReadByAll: boolean;
}

/**
 * Message response DTO
 */
export class MessageResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  chatId: string;

  @ApiProperty()
  senderId: string;

  @ApiProperty({ type: ChatUserDto })
  sender: ChatUserDto;

  @ApiProperty()
  body: string;

  @ApiPropertyOptional({ type: [String] })
  attachments?: string[];

  @ApiPropertyOptional({ type: [String] })
  deliveredTo?: string[];

  @ApiPropertyOptional({ type: [String] })
  readBy?: string[];

  @ApiProperty({ type: ReadReceiptInfoDto, description: 'Read receipt information with user details' })
  readByInfo: ReadReceiptInfoDto;

  @ApiPropertyOptional()
  clientId?: string | null;

  @ApiPropertyOptional()
  replyToMessageId?: string | null;

  @ApiPropertyOptional({ type: MessageResponseDto })
  replyTo?: MessageResponseDto | null;

  @ApiProperty()
  isEdited: boolean;

  @ApiPropertyOptional()
  editedAt?: string | null;

  @ApiPropertyOptional()
  metadata?: any;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}
