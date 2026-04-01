/**
 * Notification Type Enum
 * Defines all possible notification types in the system
 */
export enum NotificationType {
  // Project notifications
  PROJECT_ASSIGNED = 'project_assigned',
  PROJECT_UNASSIGNED = 'project_unassigned',
  PROJECT_LEAD_ASSIGNED = 'project_lead_assigned',
  PROJECT_UPDATED = 'project_updated',
  PROJECT_STATUS_CHANGED = 'project_status_changed',
  PROJECT_COMMENT = 'project_comment',

  // Task notifications
  TASK_ASSIGNED = 'task_assigned',
  TASK_UNASSIGNED = 'task_unassigned',
  TASK_UPDATED = 'task_updated',
  TASK_STATUS_CHANGED = 'task_status_changed',
  TASK_COMMENT = 'task_comment',

  // Mention notifications
  MENTION = 'mention',

  // Reminder notifications
  REMINDER = 'reminder',

  // Email notifications
  EMAIL_NEW = 'email_new',
  EMAIL_REPLY = 'email_reply',

  // Calendar notifications
  CALENDAR_EVENT = 'calendar_event',
  CALENDAR_EVENT_UPDATED = 'calendar_event_updated',

  // Team notifications
  TEAM_INVITE = 'team_invite',
  TEAM_MEMBER_ADDED = 'team_member_added',
  TEAM_MEMBER_REMOVED = 'team_member_removed',

  // Chat notifications
  CHAT_MESSAGE = 'chat_message',

  // File notifications
  FILE_UPLOADED = 'file_uploaded',
}
