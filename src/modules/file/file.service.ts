import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Inject,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, and, isNull, desc } from 'drizzle-orm';
import { DRIZZLE_CLIENT, type Database } from '../../core/db';
import { files, File } from '../content/schema/content.schema';
import { users } from '../user/schema/user.schema';
import { StorageService } from './storage.service';
import { FileQueryDto } from './dto/file-query.dto';
import { FileResponseDto } from './dto/file-response.dto';
import { EnvironmentVariables } from '../../config/env.validation';
import { v4 as uuidv4 } from 'uuid';
import { extname } from 'path';
import * as mime from 'mime-types';
import { EntitlementsService } from '../billing/entitlements.service';
import { pushHistoryCutoff } from '../billing/history-cutoff.util';

/**
 * File service handling file management operations
 */
@Injectable()
export class FileService {
  private readonly logger = new Logger(FileService.name);
  private readonly maxFileSize: number;
  private readonly allowedMimeTypes: string[] | null;

  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly storageService: StorageService,
    private readonly configService: ConfigService<EnvironmentVariables>,
    private readonly entitlements: EntitlementsService,
  ) {
    this.maxFileSize = this.configService.get('STORAGE_MAX_FILE_SIZE', { infer: true }) || 104857600;
    const allowedTypesStr = this.configService.get('STORAGE_ALLOWED_MIME_TYPES', { infer: true });
    this.allowedMimeTypes = allowedTypesStr ? allowedTypesStr.split(',').map((t) => t.trim()) : null;
  }

  /**
   * Upload a file
   * Files can be uploaded without linking to a resource initially.
   * They can be linked later using linkFile() method.
   */
  async uploadFile(
    file: Express.Multer.File,
    tenantId: string,
    uploaderId: string,
    source?: 'project' | 'task' | 'chat' | 'project_update' | 'other',
    projectId?: string,
    taskId?: string,
    chatId?: string,
    projectUpdateId?: string,
  ): Promise<FileResponseDto> {
    // Validate file size
    if (file.size > this.maxFileSize) {
      throw new BadRequestException(`File size exceeds maximum allowed size of ${this.maxFileSize} bytes`);
    }

    // Validate MIME type if whitelist is configured
    if (this.allowedMimeTypes && !this.allowedMimeTypes.includes(file.mimetype)) {
      throw new BadRequestException(`File type ${file.mimetype} is not allowed`);
    }

    // Plan storage limit (EPIC-03): reject before pushing bytes to storage.
    await this.entitlements.assertStorageAvailable(tenantId, file.size);

    // Determine bucket based on source
    const bucket = this.getBucketName(source);

    // Generate unique key with extension
    const extension = extname(file.originalname) || this.getExtensionFromMimeType(file.mimetype);
    const key = `${uuidv4()}${extension}`;

    try {
      // Upload to storage
      await this.storageService.uploadFile(file.buffer, key, bucket, file.mimetype);

      // Save file metadata to database with temporary URL
      const [fileRecord] = await this.db
        .insert(files)
        .values({
          tenantId,
          uploaderId,
          originalName: file.originalname,
          url: '', // Temporary, will be updated below
          key,
          bucket,
          sizeBytes: file.size,
          mimeType: file.mimetype,
          projectId: projectId || null,
          taskId: taskId || null,
          chatId: chatId || null,
          projectUpdateId: projectUpdateId || null,
          source: source || null,
          metadata: this.extractFileMetadata(file),
        })
        .returning();

      // Generate public URL using the file ID
      const url = this.storageService.getPublicUrl(fileRecord.id);

      // Update the file record with the correct URL
      const [updatedFileRecord] = await this.db
        .update(files)
        .set({ url })
        .where(eq(files.id, fileRecord.id))
        .returning();

      this.logger.log(`File uploaded successfully: ${updatedFileRecord.id}`);
      return this.toResponseDto(updatedFileRecord);
    } catch (error) {
      this.logger.error(`Failed to upload file: ${error.message}`, error.stack);
      throw new InternalServerErrorException('Failed to upload file');
    }
  }

  /**
   * Get file by ID
   */
  async getFile(fileId: string, tenantId: string): Promise<FileResponseDto> {
    const file = await this.db.query.files.findFirst({
      where: and(eq(files.id, fileId), eq(files.tenantId, tenantId), isNull(files.deletedAt)),
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }

    return this.toResponseDto(file);
  }

  /**
   * List files with filters
   */
  async listFiles(query: FileQueryDto, tenantId: string): Promise<{ files: FileResponseDto[]; total: number }> {
    const { page = 1, limit = 20, projectId, taskId, chatId, uploaderId, mimeType, source } = query;
    const offset = (page - 1) * limit;

    // Build filter conditions
    const conditions = [eq(files.tenantId, tenantId), isNull(files.deletedAt)];

    // History window (EPIC-03): hide files older than the plan's cutoff.
    pushHistoryCutoff(conditions, files.createdAt, await this.entitlements.getHistoryCutoff(tenantId));

    if (projectId) {
      conditions.push(eq(files.projectId, projectId));
    }
    if (taskId) {
      conditions.push(eq(files.taskId, taskId));
    }
    if (chatId) {
      conditions.push(eq(files.chatId, chatId));
    }
    if (uploaderId) {
      conditions.push(eq(files.uploaderId, uploaderId));
    }
    if (mimeType) {
      conditions.push(eq(files.mimeType, mimeType));
    }
    if (source) {
      conditions.push(eq(files.source, source as any));
    }

    // Query files
    const fileList = await this.db.query.files.findMany({
      where: and(...conditions),
      orderBy: [desc(files.createdAt)],
      limit,
      offset,
    });

    // Count total
    const [{ count }] = await this.db
      .select({ count: files.id })
      .from(files)
      .where(and(...conditions));

    // Transform to DTOs with uploader data
    const filesWithUploaders = await Promise.all(fileList.map((f) => this.toResponseDto(f)));

    return {
      files: filesWithUploaders,
      total: Number(count),
    };
  }

  /**
   * Rename file
   */
  async renameFile(fileId: string, tenantId: string, newName: string): Promise<FileResponseDto> {
    const file = await this.db.query.files.findFirst({
      where: and(eq(files.id, fileId), eq(files.tenantId, tenantId), isNull(files.deletedAt)),
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }

    const [updated] = await this.db
      .update(files)
      .set({ originalName: newName, updatedAt: new Date() })
      .where(eq(files.id, fileId))
      .returning();

    this.logger.log(`File renamed: ${fileId} -> ${newName}`);
    return this.toResponseDto(updated);
  }

  /**
   * Link file to a resource (project, task, or chat)
   * This allows files to be uploaded first and linked later
   */
  async linkFile(
    fileId: string,
    tenantId: string,
    linkType: 'project' | 'task' | 'chat' | 'project_update',
    resourceId: string,
  ): Promise<FileResponseDto> {
    const file = await this.db.query.files.findFirst({
      where: and(eq(files.id, fileId), eq(files.tenantId, tenantId), isNull(files.deletedAt)),
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }

    // Update the appropriate ID based on link type
    const updateData: any = { updatedAt: new Date() };
    if (linkType === 'project') {
      updateData.projectId = resourceId;
    } else if (linkType === 'task') {
      updateData.taskId = resourceId;
    } else if (linkType === 'chat') {
      updateData.chatId = resourceId;
    } else if (linkType === 'project_update') {
      updateData.projectUpdateId = resourceId;
    }

    const [updated] = await this.db.update(files).set(updateData).where(eq(files.id, fileId)).returning();

    this.logger.log(`File ${fileId} linked to ${linkType}: ${resourceId}`);
    return this.toResponseDto(updated);
  }

  /**
   * Unlink file from a resource
   * Sets the resource ID to null without deleting the file
   */
  async unlinkFile(
    fileId: string,
    tenantId: string,
    linkType: 'project' | 'task' | 'chat' | 'project_update',
  ): Promise<FileResponseDto> {
    const file = await this.db.query.files.findFirst({
      where: and(eq(files.id, fileId), eq(files.tenantId, tenantId), isNull(files.deletedAt)),
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }

    // Clear the appropriate ID based on link type
    const updateData: any = { updatedAt: new Date() };
    if (linkType === 'project') {
      updateData.projectId = null;
    } else if (linkType === 'task') {
      updateData.taskId = null;
    } else if (linkType === 'chat') {
      updateData.chatId = null;
    } else if (linkType === 'project_update') {
      updateData.projectUpdateId = null;
    }

    const [updated] = await this.db.update(files).set(updateData).where(eq(files.id, fileId)).returning();

    this.logger.log(`File ${fileId} unlinked from ${linkType}`);
    return this.toResponseDto(updated);
  }

  /**
   * Delete file (soft delete)
   */
  async deleteFile(fileId: string, tenantId: string): Promise<void> {
    const file = await this.db.query.files.findFirst({
      where: and(eq(files.id, fileId), eq(files.tenantId, tenantId), isNull(files.deletedAt)),
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }

    // Soft delete in database
    await this.db.update(files).set({ deletedAt: new Date() }).where(eq(files.id, fileId));

    this.logger.log(`File soft deleted: ${fileId}`);

    // Note: Physical file deletion can be handled by a background job
    // For now, we keep the physical file
  }

  /**
   * Download file
   */
  async downloadFile(fileId: string, tenantId: string): Promise<{ stream: NodeJS.ReadableStream; file: File }> {
    const file = await this.db.query.files.findFirst({
      where: and(eq(files.id, fileId), eq(files.tenantId, tenantId), isNull(files.deletedAt)),
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }

    try {
      const stream = await this.storageService.downloadFile(file.key, file.bucket);
      return { stream, file };
    } catch (error) {
      this.logger.error(`Failed to download file: ${error.message}`, error.stack);
      throw new InternalServerErrorException('Failed to download file');
    }
  }

  /**
   * Verify file access for authorization
   */
  async verifyFileAccess(fileId: string, tenantId: string, userId: string): Promise<boolean> {
    const file = await this.db.query.files.findFirst({
      where: and(eq(files.id, fileId), eq(files.tenantId, tenantId), isNull(files.deletedAt)),
    });

    if (!file) {
      return false;
    }

    // Tenant isolation check (already passed if file found with matching tenantId)
    // Additional resource-based access checks would go here
    // For example: verify user has access to linked project/task/chat
    // This is simplified - in production, you'd check project/task/chat membership

    return true;
  }

  /**
   * Get bucket name based on source
   */
  private getBucketName(source?: 'project' | 'task' | 'chat' | 'project_update' | 'other'): string {
    switch (source) {
      case 'project':
        return 'projects';
      case 'task':
        return 'tasks';
      case 'chat':
        return 'chats';
      case 'project_update':
        return 'project-updates';
      case 'other':
        return 'other';
      default:
        return 'general';
    }
  }

  /**
   * Get file extension from MIME type
   */
  private getExtensionFromMimeType(mimeType: string): string {
    const ext = mime.extension(mimeType);
    return ext ? `.${ext}` : '';
  }

  /**
   * Extract metadata from file
   */
  private extractFileMetadata(file: Express.Multer.File): Record<string, any> | null {
    const metadata: Record<string, any> = {};

    // Add basic metadata
    if (file.encoding) {
      metadata.encoding = file.encoding;
    }

    // Add image-specific metadata if available
    // This would require additional libraries like 'sharp' for image processing
    // For now, just store basic info
    if (file.mimetype.startsWith('image/')) {
      metadata.type = 'image';
    } else if (file.mimetype.startsWith('video/')) {
      metadata.type = 'video';
    } else if (file.mimetype.startsWith('audio/')) {
      metadata.type = 'audio';
    } else if (file.mimetype === 'application/pdf') {
      metadata.type = 'pdf';
    } else {
      metadata.type = 'document';
    }

    return Object.keys(metadata).length > 0 ? metadata : null;
  }

  /**
   * Convert database record to response DTO
   */
  private async toResponseDto(file: File): Promise<FileResponseDto> {
    // Fetch uploader user data
    const [uploaderData] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
      })
      .from(users)
      .where(and(eq(users.id, file.uploaderId), isNull(users.deletedAt)))
      .limit(1);

    return {
      id: file.id,
      uploader: uploaderData || { id: file.uploaderId, displayName: 'Unknown User', email: '', avatarUrl: null },
      originalName: file.originalName || 'unnamed',
      url: file.url,
      key: file.key,
      bucket: file.bucket,
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      metadata: file.metadata || undefined,
      projectId: file.projectId || undefined,
      taskId: file.taskId || undefined,
      chatId: file.chatId || undefined,
      source: file.source || '',
      createdAt: file.createdAt,
      updatedAt: file.updatedAt,
    };
  }
}
