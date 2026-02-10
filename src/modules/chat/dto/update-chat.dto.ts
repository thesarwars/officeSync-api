import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

/**
 * DTO for updating group chat details
 * Only applicable to group chats, only by admins
 */
export class UpdateChatDto {
  @ApiPropertyOptional({
    description: 'Group chat name',
    example: 'Project Alpha Team - Updated',
    minLength: 1,
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    description: 'Group chat avatar URL',
    example: 'https://example.com/new-avatar.png',
  })
  @IsOptional()
  @IsString()
  avatar?: string;

  @ApiPropertyOptional({
    description: 'Group chat description',
    example: 'Updated team chat for Project Alpha',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}
