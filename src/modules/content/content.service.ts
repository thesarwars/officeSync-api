import { Injectable, NotFoundException, ForbiddenException, Inject } from '@nestjs/common';
import { eq, and, isNull, desc } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import {
  comments,
  notes,
  files,
  projectUpdates,
  type Comment,
  type Note,
  type File,
  type ProjectUpdate,
} from './schema/content.schema';
import {
  CreateCommentDto,
  UpdateCommentDto,
  CommentResponseDto,
  CreateNoteDto,
  UpdateNoteDto,
  NoteResponseDto,
  UploadFileDto,
  FileResponseDto,
  CreateProjectUpdateDto,
  UpdateProjectUpdateDto,
  ProjectUpdateResponseDto,
} from './dto/content.dto';

/**
 * Content Service
 * Handles comments, notes, files, and project updates
 */
@Injectable()
export class ContentService {
  constructor(@Inject(DRIZZLE_CLIENT) private readonly db: Database) {}

  // ============================================================
  // Comments
  // ============================================================

  /**
   * Create a comment on a project or task
   */
  async createComment(
    entityType: 'project' | 'task',
    entityId: string,
    authorId: string,
    createDto: CreateCommentDto,
  ): Promise<CommentResponseDto> {
    const [comment] = await this.db
      .insert(comments)
      .values({
        entityType,
        entityId,
        authorId,
        body: createDto.body,
        parentId: createDto.parentId,
        mentions: createDto.mentions || [],
      })
      .returning();

    return this.mapCommentToDto(comment);
  }

  /**
   * Get all comments for a project or task
   */
  async getComments(entityType: 'project' | 'task', entityId: string): Promise<CommentResponseDto[]> {
    const result = await this.db
      .select()
      .from(comments)
      .where(and(eq(comments.entityType, entityType), eq(comments.entityId, entityId), isNull(comments.deletedAt)))
      .orderBy(desc(comments.createdAt));

    return result.map((comment) => this.mapCommentToDto(comment));
  }

  /**
   * Update a comment
   */
  async updateComment(commentId: string, authorId: string, updateDto: UpdateCommentDto): Promise<CommentResponseDto> {
    // Check if comment exists and belongs to author
    const [existing] = await this.db
      .select()
      .from(comments)
      .where(and(eq(comments.id, commentId), isNull(comments.deletedAt)));

    if (!existing) {
      throw new NotFoundException('Comment not found');
    }

    if (existing.authorId !== authorId) {
      throw new ForbiddenException('You can only edit your own comments');
    }

    const [updated] = await this.db
      .update(comments)
      .set({
        body: updateDto.body ?? existing.body,
        mentions: updateDto.mentions ?? existing.mentions,
      })
      .where(eq(comments.id, commentId))
      .returning();

    return this.mapCommentToDto(updated);
  }

  /**
   * Delete a comment
   */
  async deleteComment(commentId: string, authorId: string): Promise<void> {
    // Check if comment exists and belongs to author
    const [existing] = await this.db
      .select()
      .from(comments)
      .where(and(eq(comments.id, commentId), isNull(comments.deletedAt)));

    if (!existing) {
      throw new NotFoundException('Comment not found');
    }

    if (existing.authorId !== authorId) {
      throw new ForbiddenException('You can only delete your own comments');
    }

    await this.db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, commentId));
  }

  // ============================================================
  // Notes
  // ============================================================

  /**
   * Create a note on a project or task
   */
  async createNote(
    entityType: 'project' | 'task' | null,
    entityId: string | null,
    authorId: string,
    createDto: CreateNoteDto,
  ): Promise<NoteResponseDto> {
    const [note] = await this.db
      .insert(notes)
      .values({
        entityType,
        entityId,
        authorId,
        body: createDto.body,
      })
      .returning();

    return this.mapNoteToDto(note);
  }

  /**
   * Get all notes for a project or task
   */
  async getNotes(entityType: 'project' | 'task', entityId: string): Promise<NoteResponseDto[]> {
    const result = await this.db
      .select()
      .from(notes)
      .where(and(eq(notes.entityType, entityType), eq(notes.entityId, entityId), isNull(notes.deletedAt)))
      .orderBy(desc(notes.createdAt));

    return result.map((note) => this.mapNoteToDto(note));
  }

  /**
   * Update a note
   */
  async updateNote(noteId: string, authorId: string, updateDto: UpdateNoteDto): Promise<NoteResponseDto> {
    // Check if note exists and belongs to author
    const [existing] = await this.db
      .select()
      .from(notes)
      .where(and(eq(notes.id, noteId), isNull(notes.deletedAt)));

    if (!existing) {
      throw new NotFoundException('Note not found');
    }

    if (existing.authorId !== authorId) {
      throw new ForbiddenException('You can only edit your own notes');
    }

    const [updated] = await this.db
      .update(notes)
      .set({
        body: updateDto.body ?? existing.body,
      })
      .where(eq(notes.id, noteId))
      .returning();

    return this.mapNoteToDto(updated);
  }

  /**
   * Delete a note
   */
  async deleteNote(noteId: string, authorId: string): Promise<void> {
    // Check if note exists and belongs to author
    const [existing] = await this.db
      .select()
      .from(notes)
      .where(and(eq(notes.id, noteId), isNull(notes.deletedAt)));

    if (!existing) {
      throw new NotFoundException('Note not found');
    }

    if (existing.authorId !== authorId) {
      throw new ForbiddenException('You can only delete your own notes');
    }

    await this.db.update(notes).set({ deletedAt: new Date() }).where(eq(notes.id, noteId));
  }

  // ============================================================
  // Files
  // ============================================================

  /**
   * Upload a file to a project or task
   */
  async uploadFile(
    tenantId: string,
    uploaderId: string,
    projectId: string | null,
    taskId: string | null,
    chatId: string | null,
    uploadDto: UploadFileDto,
  ): Promise<FileResponseDto> {
    const [file] = await this.db
      .insert(files)
      .values({
        tenantId,
        uploaderId,
        url: uploadDto.url,
        key: uploadDto.key,
        bucket: uploadDto.bucket,
        sizeBytes: uploadDto.sizeBytes,
        mimeType: uploadDto.mimeType,
        projectId,
        taskId,
        chatId,
        source: uploadDto.source,
      })
      .returning();

    return this.mapFileToDto(file);
  }

  /**
   * Get all files for a project or task
   */
  async getFiles(source: 'project' | 'task', entityId: string): Promise<FileResponseDto[]> {
    const condition = source === 'project' ? eq(files.projectId, entityId) : eq(files.taskId, entityId);

    const result = await this.db
      .select()
      .from(files)
      .where(and(condition, isNull(files.deletedAt)))
      .orderBy(desc(files.createdAt));

    return result.map((file) => this.mapFileToDto(file));
  }

  /**
   * Delete a file
   */
  async deleteFile(fileId: string, uploaderId: string): Promise<void> {
    // Check if file exists and belongs to uploader
    const [existing] = await this.db
      .select()
      .from(files)
      .where(and(eq(files.id, fileId), isNull(files.deletedAt)));

    if (!existing) {
      throw new NotFoundException('File not found');
    }

    if (existing.uploaderId !== uploaderId) {
      throw new ForbiddenException('You can only delete your own files');
    }

    await this.db.update(files).set({ deletedAt: new Date() }).where(eq(files.id, fileId));
  }

  // ============================================================
  // Project Updates
  // ============================================================

  /**
   * Create a project update
   */
  async createProjectUpdate(
    projectId: string,
    authorId: string,
    createDto: CreateProjectUpdateDto,
  ): Promise<ProjectUpdateResponseDto> {
    const [update] = await this.db
      .insert(projectUpdates)
      .values({
        projectId,
        updateTypeId: createDto.updateTypeId,
        authorId,
        body: createDto.body,
      })
      .returning();

    return this.mapProjectUpdateToDto(update);
  }

  /**
   * Get all updates for a project
   */
  async getProjectUpdates(projectId: string): Promise<ProjectUpdateResponseDto[]> {
    const result = await this.db
      .select()
      .from(projectUpdates)
      .where(and(eq(projectUpdates.projectId, projectId), isNull(projectUpdates.deletedAt)))
      .orderBy(desc(projectUpdates.createdAt));

    return result.map((update) => this.mapProjectUpdateToDto(update));
  }

  /**
   * Update a project update
   */
  async updateProjectUpdate(
    updateId: string,
    authorId: string,
    updateDto: UpdateProjectUpdateDto,
  ): Promise<ProjectUpdateResponseDto> {
    // Check if update exists and belongs to author
    const [existing] = await this.db
      .select()
      .from(projectUpdates)
      .where(and(eq(projectUpdates.id, updateId), isNull(projectUpdates.deletedAt)));

    if (!existing) {
      throw new NotFoundException('Project update not found');
    }

    if (existing.authorId !== authorId) {
      throw new ForbiddenException('You can only edit your own updates');
    }

    const [updated] = await this.db
      .update(projectUpdates)
      .set({
        updateTypeId: updateDto.updateTypeId ?? existing.updateTypeId,
        body: updateDto.body ?? existing.body,
      })
      .where(eq(projectUpdates.id, updateId))
      .returning();

    return this.mapProjectUpdateToDto(updated);
  }

  /**
   * Delete a project update
   */
  async deleteProjectUpdate(updateId: string, authorId: string): Promise<void> {
    // Check if update exists and belongs to author
    const [existing] = await this.db
      .select()
      .from(projectUpdates)
      .where(and(eq(projectUpdates.id, updateId), isNull(projectUpdates.deletedAt)));

    if (!existing) {
      throw new NotFoundException('Project update not found');
    }

    if (existing.authorId !== authorId) {
      throw new ForbiddenException('You can only delete your own updates');
    }

    await this.db.update(projectUpdates).set({ deletedAt: new Date() }).where(eq(projectUpdates.id, updateId));
  }

  // ============================================================
  // Mappers
  // ============================================================

  private mapCommentToDto(comment: Comment): CommentResponseDto {
    return {
      id: comment.id,
      entityType: comment.entityType,
      entityId: comment.entityId,
      authorId: comment.authorId,
      parentId: comment.parentId,
      body: comment.body,
      mentions: comment.mentions,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
    };
  }

  private mapNoteToDto(note: Note): NoteResponseDto {
    return {
      id: note.id,
      entityType: note.entityType,
      entityId: note.entityId,
      authorId: note.authorId,
      body: note.body,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    };
  }

  private mapFileToDto(file: File): FileResponseDto {
    return {
      id: file.id,
      uploaderId: file.uploaderId,
      url: file.url,
      key: file.key,
      bucket: file.bucket,
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      projectId: file.projectId,
      taskId: file.taskId,
      chatId: file.chatId,
      source: file.source,
      createdAt: file.createdAt,
      updatedAt: file.updatedAt,
    };
  }

  private mapProjectUpdateToDto(update: ProjectUpdate): ProjectUpdateResponseDto {
    return {
      id: update.id,
      projectId: update.projectId,
      updateTypeId: update.updateTypeId,
      authorId: update.authorId,
      body: update.body,
      createdAt: update.createdAt,
      updatedAt: update.updatedAt,
    };
  }
}
