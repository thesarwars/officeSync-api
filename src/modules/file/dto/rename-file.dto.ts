import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsNotEmpty, MaxLength } from 'class-validator';

/**
 * DTO for renaming a file
 */
export class RenameFileDto {
  @ApiProperty({ description: 'New filename', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  originalName: string;
}
