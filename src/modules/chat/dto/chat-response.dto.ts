import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * User info for chat responses
 */
export class ChatUserDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty()
  email: string;

  @ApiPropertyOptional()
  avatarUrl?: string | null;
}

/**
 * Chat participant with settings
 */
export class ChatParticipantDto extends ChatUserDto {
  @ApiProperty()
  isMuted: boolean;

  @ApiProperty()
  isPinned: boolean;

  @ApiProperty()
  isArchived: boolean;

  @ApiProperty()
  isAdmin: boolean;

  @ApiPropertyOptional()
  lastReadAt?: string | null;

  @ApiProperty()
  joinedAt: string;

  @ApiPropertyOptional({ description: 'When the participant left the chat (null if still active)' })
  leftAt?: string | null;
}

/**
 * Last message preview in chat list
 */
export class LastMessageDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  body: string;

  @ApiProperty()
  senderId: string;

  @ApiProperty()
  senderName: string;

  @ApiProperty()
  createdAt: string;
}

/**
 * Chat response DTO
 */
export class ChatResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  tenantId: string;

  @ApiProperty({ enum: ['direct', 'group'] })
  type: 'direct' | 'group';

  @ApiProperty({ enum: ['project', 'task', 'direct', 'group', 'team'] })
  scopeType: 'project' | 'task' | 'direct' | 'group' | 'team';

  @ApiPropertyOptional()
  scopeId?: string | null;

  @ApiProperty()
  createdBy: string;

  @ApiPropertyOptional()
  name?: string | null;

  @ApiPropertyOptional()
  avatar?: string | null;

  @ApiPropertyOptional()
  description?: string | null;

  @ApiProperty({
    description: 'Display name for the chat (computed: other user for direct, group name for group)',
  })
  displayName: string;

  @ApiPropertyOptional({
    description: 'Display avatar for the chat (computed: other user avatar for direct, group avatar for group)',
  })
  displayAvatar?: string | null;

  @ApiProperty({ type: [ChatParticipantDto] })
  participants: ChatParticipantDto[];

  @ApiPropertyOptional({ type: LastMessageDto })
  lastMessage?: LastMessageDto | null;

  @ApiProperty()
  unreadCount: number;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}
