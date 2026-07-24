/**
 * Activity action types - Hybrid approach
 * Balances simplicity with filtering capabilities
 */

/**
 * Core actions
 */
export const CORE_ACTIONS = {
  CREATED: 'created',
  UPDATED: 'updated',
  DELETED: 'deleted',
} as const;

/**
 * Specific high-value actions for filtering and UI rendering
 */
export const SPECIFIC_ACTIONS = {
  // Status and workflow
  STATUS_CHANGED: 'status_changed',

  // People and assignments
  ASSIGNEE_ADDED: 'assignee_added',
  ASSIGNEE_REMOVED: 'assignee_removed',
  LEAD_CHANGED: 'lead_changed',
  TEAM_CHANGED: 'team_changed',

  // Priority and categorization
  PRIORITY_CHANGED: 'priority_changed',
  LABEL_ADDED: 'label_added',
  LABEL_REMOVED: 'label_removed',

  // Dates and planning
  DATES_CHANGED: 'dates_changed',
  BUDGET_CHANGED: 'budget_changed',

  // Content and collaboration
  COMMENT_ADDED: 'comment_added',
  COMMENT_CHANGED: 'comment_changed',
  COMMENT_REMOVED: 'comment_removed',
  NOTE_ADDED: 'note_added',
  NOTE_CHANGED: 'note_changed',
  NOTE_REMOVED: 'note_removed',
  FILE_UPLOADED: 'file_uploaded',
  FILE_REMOVED: 'file_removed',
  UPDATE_POSTED: 'update_posted',
  UPDATE_CHANGED: 'update_changed',
  UPDATE_REMOVED: 'update_removed',

  // Email/message integration
  EMAIL_LINKED: 'email_linked',
  EMAIL_UNLINKED: 'email_unlinked',
  MESSAGE_LINKED: 'message_linked',
  MESSAGE_UNLINKED: 'message_unlinked',

  // Task specific
  TASK_CREATED: 'task_created', // When a task is created under a project
  SUBTASK_CREATED: 'subtask_created',
  PARENT_CHANGED: 'parent_changed',
  PROJECT_CHANGED: 'project_changed',
} as const;

/**
 * All activity actions combined
 */
export const ACTIVITY_ACTIONS = {
  ...CORE_ACTIONS,
  ...SPECIFIC_ACTIONS,
} as const;

/**
 * Type for all activity actions
 */
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[keyof typeof ACTIVITY_ACTIONS];

/**
 * Array of all action values for validation
 */
export const ALL_ACTION_VALUES = Object.values(ACTIVITY_ACTIONS);

/**
 * Activity actions a GUEST may see (EPIC-02). Deliberately excludes people/
 * membership churn (assignee/lead/team changes), budget, and email/message
 * integration events — the "non-sensitive activities" carve-out in STORY-015.
 * A guest's activity feed is filtered to this set at the service layer.
 */
export const GUEST_VISIBLE_ACTIONS: string[] = [
  ...Object.values(CORE_ACTIONS),
  SPECIFIC_ACTIONS.STATUS_CHANGED,
  SPECIFIC_ACTIONS.PRIORITY_CHANGED,
  SPECIFIC_ACTIONS.LABEL_ADDED,
  SPECIFIC_ACTIONS.LABEL_REMOVED,
  SPECIFIC_ACTIONS.DATES_CHANGED,
  SPECIFIC_ACTIONS.COMMENT_ADDED,
  SPECIFIC_ACTIONS.COMMENT_CHANGED,
  SPECIFIC_ACTIONS.COMMENT_REMOVED,
  SPECIFIC_ACTIONS.NOTE_ADDED,
  SPECIFIC_ACTIONS.NOTE_CHANGED,
  SPECIFIC_ACTIONS.NOTE_REMOVED,
  SPECIFIC_ACTIONS.FILE_UPLOADED,
  SPECIFIC_ACTIONS.FILE_REMOVED,
  SPECIFIC_ACTIONS.UPDATE_POSTED,
  SPECIFIC_ACTIONS.UPDATE_CHANGED,
  SPECIFIC_ACTIONS.UPDATE_REMOVED,
  SPECIFIC_ACTIONS.TASK_CREATED,
  SPECIFIC_ACTIONS.SUBTASK_CREATED,
];

/**
 * Action categories for grouping in UI
 */
export const ACTION_CATEGORIES = {
  CORE: Object.values(CORE_ACTIONS),
  PEOPLE: [
    SPECIFIC_ACTIONS.ASSIGNEE_ADDED,
    SPECIFIC_ACTIONS.ASSIGNEE_REMOVED,
    SPECIFIC_ACTIONS.LEAD_CHANGED,
    SPECIFIC_ACTIONS.TEAM_CHANGED,
  ],
  STATUS: [SPECIFIC_ACTIONS.STATUS_CHANGED, SPECIFIC_ACTIONS.PRIORITY_CHANGED],
  LABELS: [SPECIFIC_ACTIONS.LABEL_ADDED, SPECIFIC_ACTIONS.LABEL_REMOVED],
  CONTENT: [
    SPECIFIC_ACTIONS.COMMENT_ADDED,
    SPECIFIC_ACTIONS.COMMENT_CHANGED,
    SPECIFIC_ACTIONS.COMMENT_REMOVED,
    SPECIFIC_ACTIONS.NOTE_ADDED,
    SPECIFIC_ACTIONS.NOTE_CHANGED,
    SPECIFIC_ACTIONS.NOTE_REMOVED,
    SPECIFIC_ACTIONS.FILE_UPLOADED,
    SPECIFIC_ACTIONS.FILE_REMOVED,
    SPECIFIC_ACTIONS.UPDATE_POSTED,
    SPECIFIC_ACTIONS.UPDATE_CHANGED,
    SPECIFIC_ACTIONS.UPDATE_REMOVED,
  ],
  INTEGRATION: [
    SPECIFIC_ACTIONS.EMAIL_LINKED,
    SPECIFIC_ACTIONS.EMAIL_UNLINKED,
    SPECIFIC_ACTIONS.MESSAGE_LINKED,
    SPECIFIC_ACTIONS.MESSAGE_UNLINKED,
  ],
} as const;
