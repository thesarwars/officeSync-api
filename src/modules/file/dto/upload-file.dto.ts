import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';

export enum FileSource {
  PROJECT = 'project',
  TASK = 'task',
  CHAT = 'chat',
}

/**
 * DTO for file upload
 */
export class UploadFileDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: 'File to upload',
  })
  file: Express.Multer.File;

  @ApiProperty({
    enum: FileSource,
    description: 'Source of the file (project, task, or chat)',
  })
  @IsEnum(FileSource)
  source: FileSource;

  @ApiPropertyOptional({
    description: 'Project ID (required if source is project)',
  })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({
    description: 'Task ID (required if source is task)',
  })
  @IsOptional()
  @IsUUID()
  taskId?: string;

  @ApiPropertyOptional({
    description: 'Chat ID (required if source is chat)',
  })
  @IsOptional()
  @IsUUID()
  chatId?: string;
}
