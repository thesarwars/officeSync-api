import { pgTable, uuid, timestamp } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { projects } from '../../project/schema/project.schema';
import { tasks } from '../../task/schema/task.schema';
import { projectLabels } from '../../settings/schema/settings.schema';
import { users } from '../../user/schema/user.schema';

/**
 * Gantt tasks table
 * Tracks task timeline for gantt chart visualization
 * Stores start and end times that can be edited directly from gantt interface
 */
export const ganttTasks = pgTable('gantt_tasks', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  taskId: uuid('task_id')
    .notNull()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  startTime: timestamp('start_time', { withTimezone: true }).notNull(), // Editable from gantt
  endTime: timestamp('end_time', { withTimezone: true }).notNull(), // Editable from gantt
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Gantt tasks relations
 */
export const ganttTasksRelations = relations(ganttTasks, ({ one }) => ({
  tenant: one(tenants, {
    fields: [ganttTasks.tenantId],
    references: [tenants.id],
  }),
  project: one(projects, {
    fields: [ganttTasks.projectId],
    references: [projects.id],
  }),
  task: one(tasks, {
    fields: [ganttTasks.taskId],
    references: [tasks.id],
  }),
}));

/**
 * Gantt label events table
 * Tracks label event periods for gantt chart visualization
 * One label may have multiple event records (e.g., "budget issue" occurring multiple times)
 */
export const ganttLabelEvents = pgTable('gantt_label_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  labelId: uuid('label_id')
    .notNull()
    .references(() => projectLabels.id, { onDelete: 'cascade' }),
  activeFrom: timestamp('active_from', { withTimezone: true }).notNull(), // Editable from gantt
  activeTo: timestamp('active_to', { withTimezone: true }).notNull(), // Editable from gantt
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id), // Who created/toggled it
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(), // When the event was logged
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Gantt label events relations
 */
export const ganttLabelEventsRelations = relations(ganttLabelEvents, ({ one }) => ({
  tenant: one(tenants, {
    fields: [ganttLabelEvents.tenantId],
    references: [tenants.id],
  }),
  project: one(projects, {
    fields: [ganttLabelEvents.projectId],
    references: [projects.id],
  }),
  label: one(projectLabels, {
    fields: [ganttLabelEvents.labelId],
    references: [projectLabels.id],
  }),
  creator: one(users, {
    fields: [ganttLabelEvents.createdBy],
    references: [users.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type GanttTask = typeof ganttTasks.$inferSelect;
export type InsertGanttTask = typeof ganttTasks.$inferInsert;

export type GanttLabelEvent = typeof ganttLabelEvents.$inferSelect;
export type InsertGanttLabelEvent = typeof ganttLabelEvents.$inferInsert;
