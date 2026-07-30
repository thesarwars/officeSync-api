/**
 * Aggregated Drizzle ORM schema
 * Exports all table definitions and relations from all modules
 */

// Tenant schemas
export * from './modules/tenant/schema/tenant.schema';

// User schemas
export * from './modules/user/schema/user.schema';

// Team schemas
export * from './modules/team/schema/team.schema';

// Workspace schemas
export * from './modules/workspace/schema/workspace-member.schema';

// Guest schemas (EPIC-02)
export * from './modules/guest/schema/guest.schema';

// Invite schemas
export * from './modules/invite/schema/invite.schema';

// Integration schemas
export * from './modules/integration/schema/integration.schema';

// Project schemas
export * from './modules/project/schema/project.schema';
export * from './modules/project/schema/project-timeline.schema';

// Task schemas
export * from './modules/task/schema/task.schema';

// Gantt schemas
export * from './modules/gantt/schema/gantt.schema';

// Settings schemas (statuses, labels, updates, toggles)
export * from './modules/settings/schema/settings.schema';
export * from './modules/settings/schema/toggles.schema';

// Content schemas (comments, notes, files, activities)
export * from './modules/content/schema/content.schema';

// Chat schemas
export * from './modules/chat/schema/chat.schema';

// Notification and reminder schemas
export * from './modules/notification/schema/notification.schema';

// Billing schemas
export * from './modules/billing/schema/billing.schema';

// Audit schemas
export * from './modules/audit/schema/audit.schema';

// Back-office schemas (EPIC-06)
export * from './modules/back-office/schema/backoffice-user.schema';
export * from './modules/back-office/schema/backoffice-audit-log.schema';
