import { IsString, MinLength, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * DTO for updating a message
 */
export class UpdateMessageDto {
  @ApiProperty({
    description: 'New message body text',
    example: 'Hello, how are you doing?',
    minLength: 1,
    maxLength: 10000,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  body: string;
}
