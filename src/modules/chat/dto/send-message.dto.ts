import { IsString, IsOptional, IsUUID, IsArray, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * DTO for sending a chat message
 */
export class SendMessageDto {
  @ApiPropertyOptional({
    description: 'Message body text (can be empty for file-only messages)',
    example: 'Hello, how are you?',
    maxLength: 10000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  body?: string;

  @ApiPropertyOptional({
    description: 'File attachment IDs',
    example: ['550e8400-e29b-41d4-a716-446655440000'],
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  attachments?: string[];

  @ApiPropertyOptional({
    description: 'Message ID being replied to (for threading)',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsOptional()
  @IsUUID()
  replyToMessageId?: string;

  @ApiPropertyOptional({
    description: 'Client-generated unique ID for deduplication',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsOptional()
  @IsUUID()
  clientId?: string;
}
