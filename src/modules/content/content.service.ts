import { Injectable, NotFoundException, ForbiddenException, Inject, forwardRef } from '@nestjs/common';
import { eq, and, isNull, desc, inArray } from 'drizzle-orm';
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
  ContentFileResponseDto,
  CreateProjectUpdateDto,
  UpdateProjectUpdateDto,
  ProjectUpdateResponseDto,
  ContentUserDto,
  ProjectUpdateTypeDto,
} from './dto/content.dto';
import { users } from '../user/schema/user.schema';
import { projectUpdateTypes } from '../settings/schema/settings.schema';
import { TimelineLoggerService } from '../project/timeline-logger.service';
import { projects } from '../project/schema/project.schema';
import { tasks } from '../task/schema/task.schema';
import { EntitlementsService } from '../billing/entitlements.service';
import { historyCutoff } from '../billing/history-cutoff.util';

/**
 * Content Service
 * Handles comments, notes, files, and project updates
 */
@Injectable()
export class ContentService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    @Inject(forwardRef(() => TimelineLoggerService))
    private readonly timelineLogger: TimelineLoggerService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * Assert that the project/task a piece of content hangs off belongs to the
   * caller's tenant.
   *
   * Comments and notes carry no tenant_id of their own — the parent entity is
   * the only tenancy anchor they have, and RLS is not enabled, so this check is
   * the isolation boundary for every content read.
   *
   * Deliberately does NOT filter on deletedAt: an archived project's comments
   * must keep loading for its own tenant exactly as they did before.
   */
  private async verifyParentInTenant(
    entityType: 'project' | 'task',
    entityId: string,
    tenantId: string,
  ): Promise<void> {
    const [parent] =
      entityType === 'project'
        ? await this.db
            .select({ id: projects.id })
            .from(projects)
            .where(and(eq(projects.id, entityId), eq(projects.tenantId, tenantId)))
            .limit(1)
        : await this.db
            .select({ id: tasks.id })
            .from(tasks)
            .where(and(eq(tasks.id, entityId), eq(tasks.tenantId, tenantId)))
            .limit(1);

    if (!parent) {
      throw new NotFoundException(entityType === 'project' ? 'Project not found' : 'Task not found');
    }
  }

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

    // Log to project timeline if comment is on a project
    if (entityType === 'project') {
      const [project] = await this.db.select().from(projects).where(eq(projects.id, entityId)).limit(1);

      if (project) {
        await this.timelineLogger.logEvent({
          tenantId: project.tenantId,
          projectId: entityId,
          eventType: 'project.comment',
          entityType: 'comment',
          entityId: comment.id,
          actorId: authorId,
          eventTimestamp: comment.createdAt,
        });
      }
    }

    return this.transformCommentToDto(comment);
  }

  /**
   * Get all comments for a project or task
   * Optimized: Batch fetches all users (authors + mentions) in a single query
   */
  async getComments(
    tenantId: string,
    entityType: 'project' | 'task',
    entityId: string,
  ): Promise<CommentResponseDto[]> {
    await this.verifyParentInTenant(entityType, entityId, tenantId);

    // History window (EPIC-03): hide content older than the plan's cutoff.
    const cutoff = await this.entitlements.getHistoryCutoff(tenantId);
    const result = await this.db
      .select()
      .from(comments)
      .where(
        and(
          eq(comments.entityType, entityType),
          eq(comments.entityId, entityId),
          isNull(comments.deletedAt),
          historyCutoff(comments.createdAt, cutoff),
        ),
      )
      .orderBy(desc(comments.createdAt));

    if (result.length === 0) {
      return [];
    }

    // Collect all unique user IDs (authors + mentions)
    const userIds = new Set<string>();
    result.forEach((comment) => {
      userIds.add(comment.authorId);
      comment.mentions?.forEach((mentionId) => userIds.add(mentionId));
    });

    // Batch fetch all users once
    const usersData = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(inArray(users.id, Array.from(userIds)), isNull(users.deletedAt)));

    const userMap = new Map(usersData.map((u) => [u.id, u]));

    // Transform comments with cached user data
    return result.map((comment) => ({
      id: comment.id,
      entityType: comment.entityType,
      entityId: comment.entityId,
      author: userMap.get(comment.authorId)!,
      parentId: comment.parentId,
      body: comment.body,
      mentions: (comment.mentions?.map((m) => userMap.get(m)).filter(Boolean) as ContentUserDto[]) || [],
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
    }));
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

    return this.transformCommentToDto(updated);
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

    // Also soft delete the corresponding timeline entry if it exists
    await this.timelineLogger.deleteEvent('comment', commentId);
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

    // Log to project timeline if note is on a project
    if (entityType === 'project' && entityId) {
      const [project] = await this.db.select().from(projects).where(eq(projects.id, entityId)).limit(1);

      if (project) {
        await this.timelineLogger.logEvent({
          tenantId: project.tenantId,
          projectId: entityId,
          eventType: 'project.note',
          entityType: 'note',
          entityId: note.id,
          actorId: authorId,
          eventTimestamp: note.createdAt,
        });
      }
    }

    return this.transformNoteToDto(note);
  }

  /**
   * Get all notes for a project or task
   */
  async getNotes(tenantId: string, entityType: 'project' | 'task', entityId: string): Promise<NoteResponseDto[]> {
    await this.verifyParentInTenant(entityType, entityId, tenantId);

    const cutoff = await this.entitlements.getHistoryCutoff(tenantId);
    const result = await this.db
      .select()
      .from(notes)
      .where(
        and(
          eq(notes.entityType, entityType),
          eq(notes.entityId, entityId),
          isNull(notes.deletedAt),
          historyCutoff(notes.createdAt, cutoff),
        ),
      )
      .orderBy(desc(notes.createdAt));

    return Promise.all(result.map((note) => this.transformNoteToDto(note)));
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

    return this.transformNoteToDto(updated);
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

    // Also soft delete the corresponding timeline entry if it exists
    await this.timelineLogger.deleteEvent('note', noteId);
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
  ): Promise<ContentFileResponseDto> {
    // Plan storage limit (EPIC-03) — this is the second files-insert path.
    await this.entitlements.assertStorageAvailable(tenantId, uploadDto.sizeBytes);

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

    // Log to project timeline if file is uploaded to a project
    if (projectId) {
      await this.timelineLogger.logEvent({
        tenantId,
        projectId,
        eventType: 'project.file',
        entityType: 'file',
        entityId: file.id,
        actorId: uploaderId,
        eventTimestamp: file.createdAt,
      });
    }

    return this.transformFileToDto(file);
  }

  /**
   * Get all files for a project or task
   */
  async getFiles(tenantId: string, source: 'project' | 'task', entityId: string): Promise<ContentFileResponseDto[]> {
    await this.verifyParentInTenant(source, entityId, tenantId);

    const condition = source === 'project' ? eq(files.projectId, entityId) : eq(files.taskId, entityId);

    const cutoff = await this.entitlements.getHistoryCutoff(tenantId);
    const result = await this.db
      .select()
      .from(files)
      .where(and(condition, eq(files.tenantId, tenantId), isNull(files.deletedAt), historyCutoff(files.createdAt, cutoff)))
      .orderBy(desc(files.createdAt));

    return Promise.all(result.map((file) => this.transformFileToDto(file)));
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

    // Also soft delete the corresponding timeline entry if it exists
    await this.timelineLogger.deleteEvent('file', fileId);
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

    // If fileIds provided, link files to this update
    if (createDto.fileIds && createDto.fileIds.length > 0) {
      await this.db
        .update(files)
        .set({ projectUpdateId: update.id })
        .where(and(inArray(files.id, createDto.fileIds), isNull(files.deletedAt)));
    }

    // Log to project timeline
    const [project] = await this.db.select().from(projects).where(eq(projects.id, projectId)).limit(1);

    if (project) {
      await this.timelineLogger.logEvent({
        tenantId: project.tenantId,
        projectId,
        eventType: 'project.update',
        entityType: 'project_update',
        entityId: update.id,
        actorId: authorId,
        eventTimestamp: update.createdAt,
      });
    }

    return this.transformProjectUpdateToDto(update);
  }

  /**
   * Get all updates for a project
   */
  async getProjectUpdates(tenantId: string, projectId: string): Promise<ProjectUpdateResponseDto[]> {
    await this.verifyParentInTenant('project', projectId, tenantId);

    const cutoff = await this.entitlements.getHistoryCutoff(tenantId);
    const result = await this.db
      .select()
      .from(projectUpdates)
      .where(
        and(
          eq(projectUpdates.projectId, projectId),
          isNull(projectUpdates.deletedAt),
          historyCutoff(projectUpdates.createdAt, cutoff),
        ),
      )
      .orderBy(desc(projectUpdates.createdAt));

    return Promise.all(result.map((update) => this.transformProjectUpdateToDto(update)));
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

    // If fileIds provided, replace existing file associations
    if (updateDto.fileIds !== undefined) {
      // First, unlink all existing files
      await this.db
        .update(files)
        .set({ projectUpdateId: null })
        .where(and(eq(files.projectUpdateId, updateId), isNull(files.deletedAt)));

      // Then link the new files if any
      if (updateDto.fileIds.length > 0) {
        await this.db
          .update(files)
          .set({ projectUpdateId: updateId })
          .where(and(inArray(files.id, updateDto.fileIds), isNull(files.deletedAt)));
      }
    }

    return this.transformProjectUpdateToDto(updated);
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

    // Soft delete the project update
    await this.db.update(projectUpdates).set({ deletedAt: new Date() }).where(eq(projectUpdates.id, updateId));

    // Also soft delete all related files
    await this.db
      .update(files)
      .set({ deletedAt: new Date() })
      .where(and(eq(files.projectUpdateId, updateId), isNull(files.deletedAt)));

    // Also soft delete the corresponding timeline entry if it exists
    await this.timelineLogger.deleteEvent('project_update', updateId);
  }

  // ============================================================
  // Transform Methods - Fetch related objects
  // ============================================================

  /**
   * Transform comment to DTO with related objects
   */
  private async transformCommentToDto(comment: Comment): Promise<CommentResponseDto> {
    // Fetch author
    const [authorData] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(eq(users.id, comment.authorId), isNull(users.deletedAt)))
      .limit(1);

    if (!authorData) {
      throw new NotFoundException('Comment author not found');
    }

    // Fetch mentioned users
    let mentionedUsers: ContentUserDto[] = [];
    if (comment.mentions && comment.mentions.length > 0) {
      const mentionData = await this.db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          avatarUrl: users.avatarUrl,
          role: users.role,
        })
        .from(users)
        .where(and(inArray(users.id, comment.mentions), isNull(users.deletedAt)));
      mentionedUsers = mentionData;
    }

    return {
      id: comment.id,
      entityType: comment.entityType,
      entityId: comment.entityId,
      author: authorData,
      parentId: comment.parentId,
      body: comment.body,
      mentions: mentionedUsers,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
    };
  }

  /**
   * Transform note to DTO with related objects
   */
  private async transformNoteToDto(note: Note): Promise<NoteResponseDto> {
    // Fetch author
    const [authorData] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(eq(users.id, note.authorId), isNull(users.deletedAt)))
      .limit(1);

    if (!authorData) {
      throw new NotFoundException('Note author not found');
    }

    return {
      id: note.id,
      entityType: note.entityType,
      entityId: note.entityId,
      author: authorData,
      body: note.body,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    };
  }

  /**
   * Transform file to DTO with related objects
   */
  private async transformFileToDto(file: File): Promise<ContentFileResponseDto> {
    // Fetch uploader
    const [uploaderData] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(eq(users.id, file.uploaderId), isNull(users.deletedAt)))
      .limit(1);

    if (!uploaderData) {
      throw new NotFoundException('File uploader not found');
    }

    return {
      id: file.id,
      uploader: uploaderData ?? { id: file.uploaderId, displayName: 'Unknown User', email: '', avatarUrl: null },
      originalName: file.originalName ?? 'unnamed',
      url: file.url,
      key: file.key,
      bucket: file.bucket,
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      source: file.source ?? '',
      createdAt: file.createdAt,
      updatedAt: file.updatedAt,
    };
  }

  /**
   * Transform project update to DTO with related objects
   */
  private async transformProjectUpdateToDto(update: ProjectUpdate): Promise<ProjectUpdateResponseDto> {
    // Fetch update type
    const [updateTypeData] = await this.db
      .select({
        id: projectUpdateTypes.id,
        name: projectUpdateTypes.name,
        icon: projectUpdateTypes.icon,
        color: projectUpdateTypes.color,
      })
      .from(projectUpdateTypes)
      .where(and(eq(projectUpdateTypes.id, update.updateTypeId), isNull(projectUpdateTypes.deletedAt)))
      .limit(1);

    if (!updateTypeData) {
      throw new NotFoundException('Update type not found');
    }

    // Fetch author
    const [authorData] = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(eq(users.id, update.authorId), isNull(users.deletedAt)))
      .limit(1);

    if (!authorData) {
      throw new NotFoundException('Update author not found');
    }

    // Fetch attached files
    const attachedFiles = await this.db
      .select()
      .from(files)
      .where(and(eq(files.projectUpdateId, update.id), isNull(files.deletedAt)))
      .orderBy(desc(files.createdAt));

    const filesData = attachedFiles
      ? await Promise.all(attachedFiles.map((file) => this.transformFileToDto(file)))
      : [];

    return {
      id: update.id,
      projectId: update.projectId,
      updateType: updateTypeData,
      author: authorData,
      body: update.body,
      files: filesData,
      createdAt: update.createdAt,
      updatedAt: update.updatedAt,
    };
  }
}
