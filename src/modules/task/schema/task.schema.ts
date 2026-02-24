import { pgTable, uuid, text, timestamp, date, interval, real, integer } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { projects, priorityEnum } from '../../project/schema/project.schema';
import { teams } from '../../team/schema/team.schema';
import { users } from '../../user/schema/user.schema';
import { taskStatuses } from '../../settings/schema/settings.schema';

/**
 * Tasks table
 * Stores task information and metadata
 */
export const tasks = pgTable('tasks', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').references(() => projects.id, {
    onDelete: 'set null',
  }),
  taskIdentifier: text('task_identifier').notNull(), // {project.identifier}-{number} or TASK-{number}
  parentTaskId: uuid('parent_task_id'),
  name: text('name').notNull(),
  statusId: uuid('status_id').references(() => taskStatuses.id, { onDelete: 'set null' }), // FK to task_statuses (kanban stage)
  teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
  assignees: uuid('assignees').array().notNull().default([]),
  priority: priorityEnum('priority').notNull().default('medium'),
  startDate: date('start_date'),
  endDate: date('end_date'), // Renamed from dueDate
  budget: real('budget'),
  shortSummary: text('short_summary'), // Short description
  description: text('description'),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Tasks relations
 */
export const tasksRelations = relations(tasks, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [tasks.tenantId],
    references: [tenants.id],
  }),
  project: one(projects, {
    fields: [tasks.projectId],
    references: [projects.id],
  }),
  status: one(taskStatuses, {
    fields: [tasks.statusId],
    references: [taskStatuses.id],
  }),
  team: one(teams, {
    fields: [tasks.teamId],
    references: [teams.id],
  }),
  creator: one(users, {
    fields: [tasks.createdBy],
    references: [users.id],
  }),
  parentTask: one(tasks, {
    fields: [tasks.parentTaskId],
    references: [tasks.id],
  }),
  subtasks: many(tasks),
  emails: many(taskEmails),
}));

/**
 * Task emails table
 * Links individual email messages to tasks
 */
export const taskEmails = pgTable('task_emails', {
  id: uuid('id').primaryKey().defaultRandom(),
  taskId: uuid('task_id')
    .notNull()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  messageId: text('message_id').notNull(),
  internetMessageId: text('internet_message_id'), // RFC 2822 ID, shared across all mailboxes — used for cross-user lookup
  subjectSnapshot: text('subject_snapshot'),
  linkedBy: uuid('linked_by')
    .notNull()
    .references(() => users.id),
  linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Task emails relations
 */
export const taskEmailsRelations = relations(taskEmails, ({ one }) => ({
  task: one(tasks, {
    fields: [taskEmails.taskId],
    references: [tasks.id],
  }),
  linkedByUser: one(users, {
    fields: [taskEmails.linkedBy],
    references: [users.id],
  }),
}));

/**
 * Task sequences table
 * Tracks next task number for identifier generation
 * - When projectId is NULL: tracks global TASK-{n} sequence
 * - When projectId is set: tracks project-specific {PROJECT}-{n} sequence
 */
export const taskSequences = pgTable('task_sequences', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id').references(() => projects.id, {
    onDelete: 'cascade',
  }), // NULL for global TASK-{n} sequence
  nextTaskNumber: integer('next_task_number').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Task sequences relations
 */
export const taskSequencesRelations = relations(taskSequences, ({ one }) => ({
  project: one(projects, {
    fields: [taskSequences.projectId],
    references: [projects.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type Task = typeof tasks.$inferSelect;
export type InsertTask = typeof tasks.$inferInsert;

export type TaskEmail = typeof taskEmails.$inferSelect;
export type InsertTaskEmail = typeof taskEmails.$inferInsert;

export type TaskSequence = typeof taskSequences.$inferSelect;
export type InsertTaskSequence = typeof taskSequences.$inferInsert;
