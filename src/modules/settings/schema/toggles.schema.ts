import { pgTable, uuid, timestamp, boolean } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { projects } from '../../project/schema/project.schema';
import { tasks } from '../../task/schema/task.schema';
import { projectLabels, taskLabels } from './settings.schema';
import { users } from '../../user/schema/user.schema';

/**
 * Project label toggles table
 * Tracks on/off state of labels for individual projects
 */
export const projectLabelToggles = pgTable('project_label_toggles', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  labelId: uuid('label_id')
    .notNull()
    .references(() => projectLabels.id, { onDelete: 'cascade' }),
  isActive: boolean('is_active').notNull().default(false), // Whether label is currently toggled on
  toggledAt: timestamp('toggled_at', { withTimezone: true }).notNull().defaultNow(), // When status last changed
  toggledBy: uuid('toggled_by')
    .notNull()
    .references(() => users.id), // User who changed it
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Project label toggles relations
 */
export const projectLabelTogglesRelations = relations(projectLabelToggles, ({ one }) => ({
  project: one(projects, {
    fields: [projectLabelToggles.projectId],
    references: [projects.id],
  }),
  label: one(projectLabels, {
    fields: [projectLabelToggles.labelId],
    references: [projectLabels.id],
  }),
  toggledByUser: one(users, {
    fields: [projectLabelToggles.toggledBy],
    references: [users.id],
  }),
}));

/**
 * Task label toggles table
 * Tracks on/off state of labels for individual tasks
 */
export const taskLabelToggles = pgTable('task_label_toggles', {
  id: uuid('id').primaryKey().defaultRandom(),
  taskId: uuid('task_id')
    .notNull()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  labelId: uuid('label_id')
    .notNull()
    .references(() => taskLabels.id, { onDelete: 'cascade' }),
  isActive: boolean('is_active').notNull().default(false), // Whether label is currently toggled on
  toggledAt: timestamp('toggled_at', { withTimezone: true }).notNull().defaultNow(), // When status last changed
  toggledBy: uuid('toggled_by')
    .notNull()
    .references(() => users.id), // User who changed it
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Task label toggles relations
 */
export const taskLabelTogglesRelations = relations(taskLabelToggles, ({ one }) => ({
  task: one(tasks, {
    fields: [taskLabelToggles.taskId],
    references: [tasks.id],
  }),
  label: one(taskLabels, {
    fields: [taskLabelToggles.labelId],
    references: [taskLabels.id],
  }),
  toggledByUser: one(users, {
    fields: [taskLabelToggles.toggledBy],
    references: [users.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type ProjectLabelToggle = typeof projectLabelToggles.$inferSelect;
export type InsertProjectLabelToggle = typeof projectLabelToggles.$inferInsert;

export type TaskLabelToggle = typeof taskLabelToggles.$inferSelect;
export type InsertTaskLabelToggle = typeof taskLabelToggles.$inferInsert;
