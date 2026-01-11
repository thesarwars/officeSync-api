import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';

export enum FileSource {
  PROJECT = 'project',
  TASK = 'task',
  CHAT = 'chat',
  PROJECT_UPDATE = 'project_update',
  OTHER = 'other',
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

  @ApiPropertyOptional({
    enum: FileSource,
    description: 'Source of the file (project, task, chat, project_update, or other)',
  })
  @IsEnum(FileSource)
  @IsOptional()
  source?: FileSource;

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

  @ApiPropertyOptional({
    description: 'Project Update ID (required if source is project_update)',
  })
  @IsOptional()
  @IsUUID()
  projectUpdateId?: string;
}
