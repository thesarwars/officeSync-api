import { SPECIFIC_ACTIONS, CORE_ACTIONS } from './constants/action-types';
import { sanitizePayload } from './change-detector';

/**
 * Activity payload builders
 * Helper functions to construct standardized activity payloads
 */

/**
 * Create payload for comment added
 */
export function createCommentPayload(commentId: string, commentBody: string): Record<string, any> {
  return {
    commentId,
    preview: commentBody.substring(0, 100) + (commentBody.length > 100 ? '...' : ''),
  };
}

/**
 * Create payload for note added
 */
export function createNotePayload(noteId: string, noteBody: string): Record<string, any> {
  return {
    noteId,
    preview: noteBody.substring(0, 100) + (noteBody.length > 100 ? '...' : ''),
  };
}

/**
 * Create payload for file uploaded
 */
export function createFilePayload(
  fileId: string,
  fileName: string,
  fileSize: number,
  mimeType: string,
): Record<string, any> {
  return {
    fileId,
    fileName,
    fileSize,
    mimeType,
  };
}

/**
 * Create payload for project update posted
 */
export function createProjectUpdatePayload(
  updateId: string,
  updateBody: string,
  updateTypeId: string,
): Record<string, any> {
  return {
    updateId,
    updateTypeId,
    preview: updateBody.substring(0, 100) + (updateBody.length > 100 ? '...' : ''),
  };
}

/**
 * Create payload for email/message linked
 */
export function createEmailLinkedPayload(conversationId: string, subject: string): Record<string, any> {
  return {
    conversationId,
    subject,
  };
}

/**
 * Create payload for message linked
 */
export function createMessageLinkedPayload(messageId: string, subject: string): Record<string, any> {
  return {
    messageId,
    subject,
  };
}

/**
 * Create payload for subtask created
 */
export function createSubtaskPayload(taskId: string, taskName: string, taskIdentifier: string): Record<string, any> {
  return {
    taskId,
    taskName,
    taskIdentifier,
  };
}

/**
 * Create payload for label added/removed
 */
export function createLabelPayload(labelId: string, labelName: string): Record<string, any> {
  return {
    labelId,
    labelName,
  };
}

/**
 * Validate action type
 */
export function isValidAction(action: string): boolean {
  const allActions: string[] = [...Object.values(CORE_ACTIONS), ...Object.values(SPECIFIC_ACTIONS)];
  return allActions.includes(action);
}

/**
 * Build complete activity data object ready for insertion
 */
export function buildActivityData(
  tenantId: string,
  actorId: string,
  entityType: 'project' | 'task' | 'note',
  entityId: string,
  action: string,
  payload?: Record<string, any>,
): {
  tenantId: string;
  actorId: string;
  entityType: 'project' | 'task' | 'note';
  entityId: string;
  action: string;
  payload: Record<string, any> | null;
} {
  return {
    tenantId,
    actorId,
    entityType,
    entityId,
    action,
    payload: payload ? sanitizePayload(payload) : null,
  };
}
