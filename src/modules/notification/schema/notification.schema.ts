import { pgTable, uuid, text, timestamp, pgEnum } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { users } from '../../user/schema/user.schema';

/**
 * Notifications table
 * Stores user notifications
 */
export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  payload: text('payload').$type<Record<string, any>>(),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Notifications relations
 */
export const notificationsRelations = relations(notifications, ({ one }) => ({
  tenant: one(tenants, {
    fields: [notifications.tenantId],
    references: [tenants.id],
  }),
  user: one(users, {
    fields: [notifications.userId],
    references: [users.id],
  }),
}));

/**
 * Reminder type enum
 */
export const reminderTypeEnum = pgEnum('reminder_type', ['email_followup', 'general']);

/**
 * Reminder target type enum
 */
export const reminderTargetTypeEnum = pgEnum('reminder_target_type', ['conversation', 'message']);

/**
 * Reminder status enum
 */
export const reminderStatusEnum = pgEnum('reminder_status', ['scheduled', 'skipped', 'completed', 'canceled']);

/**
 * Reminders table
 * Stores scheduled reminders for users
 */
export const reminders = pgTable('reminders', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  type: reminderTypeEnum('type').notNull(),
  targetType: reminderTargetTypeEnum('target_type'),
  targetId: text('target_id'),
  triggerAt: timestamp('trigger_at', { withTimezone: true }).notNull(),
  ruleText: text('rule_text'),
  title: text('title'),
  note: text('note'),
  conversationId: text('conversation_id'), // Email conversation ID when reminder is set from email (targetType is not null)
  status: reminderStatusEnum('status').notNull().default('scheduled'),
  statusChangedAt: timestamp('status_changed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Reminders relations
 */
export const remindersRelations = relations(reminders, ({ one }) => ({
  tenant: one(tenants, {
    fields: [reminders.tenantId],
    references: [tenants.id],
  }),
  user: one(users, {
    fields: [reminders.userId],
    references: [users.id],
  }),
}));
