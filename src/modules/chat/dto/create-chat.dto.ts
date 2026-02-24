import {
  IsEnum,
  IsOptional,
  IsUUID,
  IsString,
  IsArray,
  ArrayMinSize,
  ValidateIf,
  MinLength,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * DTO for creating a new chat
 */
export class CreateChatDto {
  @ApiProperty({
    description: 'Chat type',
    enum: ['direct', 'group'],
    example: 'direct',
  })
  @IsEnum(['direct', 'group'])
  type: 'direct' | 'group';

  @ApiProperty({
    description: 'Chat scope type',
    enum: ['project', 'task', 'direct', 'group', 'team'],
    example: 'direct',
  })
  @IsEnum(['project', 'task', 'direct', 'group', 'team'])
  scopeType: 'project' | 'task' | 'direct' | 'group' | 'team';

  @ApiPropertyOptional({
    description: 'Scope ID (project, task, or team ID) - required for scoped chats',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsOptional()
  @IsUUID()
  @ValidateIf((o) => ['project', 'task', 'team'].includes(o.scopeType))
  scopeId?: string;

  @ApiProperty({
    description: 'Participant user IDs (must include at least one other user)',
    example: ['550e8400-e29b-41d4-a716-446655440000'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  participantIds: string[];

  @ApiPropertyOptional({
    description: 'Group name (required for group chats)',
    example: 'Project Alpha Team',
    minLength: 1,
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @ValidateIf((o) => o.type === 'group')
  name?: string;

  @ApiPropertyOptional({
    description: 'Group avatar URL',
    example: 'https://example.com/avatar.png',
  })
  @IsOptional()
  @IsString()
  avatar?: string;

  @ApiPropertyOptional({
    description: 'Group description',
    example: 'Team chat for Project Alpha',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}
