import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsNotEmpty, IsUUID, IsOptional, IsArray, IsEnum, IsNumber, IsPositive } from 'class-validator';

/**
 * DTO for creating a comment
 */
export class CreateCommentDto {
  @ApiProperty({
    description: 'Comment body/content',
    example: "This looks great! Let's proceed with this approach.",
  })
  @IsString()
  @IsNotEmpty()
  body: string;

  @ApiPropertyOptional({
    description: 'Parent comment ID for threaded replies',
    example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
  })
  @IsUUID()
  @IsOptional()
  parentId?: string;

  @ApiPropertyOptional({
    description: 'Array of user IDs mentioned in the comment',
    example: ['550e8400-e29b-41d4-a716-446655440000'],
    type: [String],
  })
  @IsArray()
  @IsUUID('4', { each: true })
  @IsOptional()
  mentions?: string[];
}

/**
 * DTO for updating a comment
 */
export class UpdateCommentDto {
  @ApiPropertyOptional({
    description: 'Updated comment body',
    example: "This looks great! Let's proceed with this updated approach.",
  })
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  body?: string;

  @ApiPropertyOptional({
    description: 'Array of user IDs mentioned in the comment',
    example: ['550e8400-e29b-41d4-a716-446655440000'],
    type: [String],
  })
  @IsArray()
  @IsUUID('4', { each: true })
  @IsOptional()
  mentions?: string[];
}

/**
 * Nested DTO for user reference in content
 */
export class ContentUserDto {
  @ApiProperty({ description: 'User UUID' })
  id: string;

  @ApiProperty({ description: 'User display name' })
  displayName: string;

  @ApiProperty({ description: 'User email' })
  email: string;

  @ApiPropertyOptional({ description: 'User avatar URL' })
  avatarUrl?: string | null;

  @ApiPropertyOptional({ description: 'User role' })
  role: string | null;
}

/**
 * DTO for comment response with related objects
 */
export class CommentResponseDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  id: string;

  @ApiProperty({ example: 'project|task' })
  entityType: string;

  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  entityId: string;

  @ApiProperty({ description: 'Comment author', type: ContentUserDto })
  author: ContentUserDto;

  @ApiPropertyOptional({ description: 'Parent comment ID for threaded replies' })
  parentId?: string | null;

  @ApiProperty({ example: 'This looks great!' })
  body: string;

  @ApiProperty({ description: 'Mentioned users', type: [ContentUserDto] })
  mentions: ContentUserDto[];

  @ApiProperty({ example: '2024-01-15T10:30:00Z' })
  createdAt: Date;

  @ApiProperty({ example: '2024-01-15T10:30:00Z' })
  updatedAt: Date;
}

/**
 * DTO for creating a note
 */
export class CreateNoteDto {
  @ApiProperty({
    description: 'Note body/content',
    example: 'Important: Remember to update the documentation after deployment.',
  })
  @IsString()
  @IsNotEmpty()
  body: string;
}

/**
 * DTO for updating a note
 */
export class UpdateNoteDto {
  @ApiPropertyOptional({
    description: 'Updated note body',
    example: 'Updated: Remember to update both the documentation and changelog.',
  })
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  body?: string;
}

/**
 * DTO for note response with related objects
 */
export class NoteResponseDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  id: string;

  @ApiPropertyOptional({ example: 'project|task' })
  entityType?: string | null;

  @ApiPropertyOptional({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  entityId?: string | null;

  @ApiProperty({ description: 'Note author', type: ContentUserDto })
  author: ContentUserDto;

  @ApiProperty({ example: 'Important note content' })
  body: string;

  @ApiProperty({ example: '2024-01-15T10:30:00Z' })
  createdAt: Date;

  @ApiProperty({ example: '2024-01-15T10:30:00Z' })
  updatedAt: Date;
}

/**
 * DTO for uploading a file
 */
export class UploadFileDto {
  @ApiProperty({
    description: 'File URL from S3',
    example: 'https://s3.amazonaws.com/bucket/file.pdf',
  })
  @IsString()
  @IsNotEmpty()
  url: string;

  @ApiProperty({
    description: 'S3 object key',
    example: 'files/2024/01/file.pdf',
  })
  @IsString()
  @IsNotEmpty()
  key: string;

  @ApiProperty({
    description: 'S3 bucket name',
    example: 'officesync-uploads',
  })
  @IsString()
  @IsNotEmpty()
  bucket: string;

  @ApiProperty({
    description: 'File size in bytes',
    example: 1024000,
  })
  @IsNumber()
  @IsPositive()
  sizeBytes: number;

  @ApiProperty({
    description: 'MIME type',
    example: 'application/pdf',
  })
  @IsString()
  @IsNotEmpty()
  mimeType: string;

  @ApiPropertyOptional({
    description: 'File source',
    example: 'project',
    enum: ['chat', 'project', 'task', 'project_update', 'other'],
  })
  @IsEnum(['chat', 'project', 'task', 'project_update', 'other'])
  @IsOptional()
  source?: 'chat' | 'project' | 'task' | 'project_update' | 'other';
}

/**
 * DTO for file response with related objects (Content module legacy)
 */
export class ContentFileResponseDto {
  @ApiProperty({ description: 'File ID', example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  id: string;

  @ApiProperty({ description: 'File uploader', type: ContentUserDto })
  uploader: ContentUserDto;

  @ApiProperty({ description: 'Original filename', example: 'file.pdf' })
  originalName: string;

  @ApiProperty({ description: 'Public URL to access the file', example: 'https://s3.amazonaws.com/bucket/file.pdf' })
  url: string;

  @ApiProperty({ description: 'Storage key', example: '80e31f78-ea91-4672-bb6d-c568fa6fe5f4.pdf' })
  key: string;

  @ApiProperty({ description: 'Storage bucket', example: 'projects' })
  bucket: string;

  @ApiProperty({ description: 'File size in bytes', example: 1024000 })
  sizeBytes: number;

  @ApiProperty({ description: 'MIME type', example: 'application/pdf' })
  mimeType: string;

  @ApiPropertyOptional({ description: 'Additional file metadata', example: { type: 'document', encoding: '7bit' } })
  metadata?: Record<string, any>;

  @ApiProperty({ description: 'File source (project, task, chat, project_update or other)' })
  source: string;

  @ApiProperty({ description: 'Created at timestamp', example: '2024-01-15T10:30:00Z' })
  createdAt: Date;

  @ApiProperty({ description: 'Updated at timestamp', example: '2024-01-15T10:30:00Z' })
  updatedAt: Date;
}

/**
 * DTO for creating a project update
 */
export class CreateProjectUpdateDto {
  @ApiProperty({
    description: 'Update type ID (from project_update_types table)',
    example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
  })
  @IsUUID()
  @IsNotEmpty()
  updateTypeId: string;

  @ApiProperty({
    description: 'Update body/description',
    example: "We're on track and making great progress. All milestones met this week.",
  })
  @IsString()
  @IsNotEmpty()
  body: string;

  @ApiPropertyOptional({
    description: 'Array of file IDs to attach to this update',
    example: ['a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'],
    type: [String],
  })
  @IsArray()
  @IsUUID('4', { each: true })
  @IsOptional()
  fileIds?: string[];
}

/**
 * DTO for updating a project update
 */
export class UpdateProjectUpdateDto {
  @ApiPropertyOptional({
    description: 'Update type ID (from project_update_types table)',
    example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
  })
  @IsUUID()
  @IsOptional()
  updateTypeId?: string;

  @ApiPropertyOptional({
    description: 'Updated body/description',
    example: "We're still on track but encountered a minor delay.",
  })
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  body?: string;

  @ApiPropertyOptional({
    description: 'Array of file IDs to attach to this update',
    example: ['a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'],
    type: [String],
  })
  @IsArray()
  @IsUUID('4', { each: true })
  @IsOptional()
  fileIds?: string[];
}

/**
 * Nested DTO for update type reference
 */
export class ProjectUpdateTypeDto {
  @ApiProperty({ description: 'Update type UUID' })
  id: string;

  @ApiProperty({ description: 'Update type name' })
  name: string;

  @ApiPropertyOptional({ description: 'Update type icon' })
  icon?: string | null;

  @ApiProperty({ description: 'Update type color' })
  color: string;
}

/**
 * DTO for project update response with related objects
 */
export class ProjectUpdateResponseDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  id: string;

  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  projectId: string;

  @ApiProperty({ description: 'Update type', type: ProjectUpdateTypeDto })
  updateType: ProjectUpdateTypeDto;

  @ApiProperty({ description: 'Update author', type: ContentUserDto })
  author: ContentUserDto;

  @ApiProperty({ example: "We're on track and making great progress." })
  body: string;

  @ApiProperty({ description: 'Attached files', type: [ContentFileResponseDto] })
  files: ContentFileResponseDto[];

  @ApiProperty({ example: '2024-01-15T10:30:00Z' })
  createdAt: Date;

  @ApiProperty({ example: '2024-01-15T10:30:00Z' })
  updatedAt: Date;
}
