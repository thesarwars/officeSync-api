import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * User DTO for file uploader
 */
export class FileUploaderDto {
  @ApiProperty({ description: 'User ID' })
  id: string;

  @ApiProperty({ description: 'Display name' })
  displayName: string;

  @ApiProperty({ description: 'Email' })
  email: string;

  @ApiPropertyOptional({ description: 'Avatar URL' })
  avatarUrl: string | null;
}

/**
 * DTO for file response
 */
export class FileResponseDto {
  @ApiProperty({ description: 'File ID' })
  id: string;

  @ApiProperty({ description: 'Tenant ID' })
  tenantId: string;

  @ApiProperty({ description: 'Uploader user data', type: FileUploaderDto })
  uploader: FileUploaderDto;

  @ApiProperty({ description: 'Original filename' })
  originalName: string;

  @ApiProperty({ description: 'Public URL to access the file' })
  url: string;

  @ApiProperty({ description: 'Storage key' })
  key: string;

  @ApiProperty({ description: 'Storage bucket' })
  bucket: string;

  @ApiProperty({ description: 'File size in bytes' })
  sizeBytes: number;

  @ApiProperty({ description: 'MIME type' })
  mimeType: string;

  @ApiPropertyOptional({ description: 'Additional file metadata' })
  metadata?: Record<string, any>;

  @ApiPropertyOptional({ description: 'Associated project ID' })
  projectId?: string;

  @ApiPropertyOptional({ description: 'Associated task ID' })
  taskId?: string;

  @ApiPropertyOptional({ description: 'Associated chat ID' })
  chatId?: string;

  @ApiProperty({ description: 'File source (project, task, or chat)' })
  source: string;

  @ApiProperty({ description: 'Created at timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Updated at timestamp' })
  updatedAt: Date;
}
