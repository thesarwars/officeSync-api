import { pgTable, uuid, timestamp, boolean } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { projects } from '../../project/schema/project.schema';
import { tasks } from '../../task/schema/task.schema';
import { projectLabels, taskLabels } from './settings.schema';
import { users } from '../../user/schema/user.schema';

/**
 * Project label toggles table
 * Tracks on/off state of labels for individual projects
 * Multiple records per label allowed to maintain full activation/deactivation history
 */
export const projectLabelToggles = pgTable('project_label_toggles', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  labelId: uuid('label_id')
    .notNull()
    .references(() => projectLabels.id, { onDelete: 'cascade' }),
  isActive: boolean('is_active').notNull().default(false), // Whether label is currently active
  activeFrom: timestamp('active_from', { withTimezone: true }).notNull().defaultNow(), // When label was activated
  activeTo: timestamp('active_to', { withTimezone: true }), // When label was deactivated (null if currently active)
  activatedBy: uuid('activated_by')
    .notNull()
    .references(() => users.id), // User who activated it
  deactivatedBy: uuid('deactivated_by').references(() => users.id), // User who deactivated it (null if currently active)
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
  activatedByUser: one(users, {
    fields: [projectLabelToggles.activatedBy],
    references: [users.id],
    relationName: 'activatedBy',
  }),
  deactivatedByUser: one(users, {
    fields: [projectLabelToggles.deactivatedBy],
    references: [users.id],
    relationName: 'deactivatedBy',
  }),
}));

/**
 * Task label toggles table
 * Tracks on/off state of labels for individual tasks
 * Multiple records per label allowed to maintain full activation/deactivation history
 */
export const taskLabelToggles = pgTable('task_label_toggles', {
  id: uuid('id').primaryKey().defaultRandom(),
  taskId: uuid('task_id')
    .notNull()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  labelId: uuid('label_id')
    .notNull()
    .references(() => taskLabels.id, { onDelete: 'cascade' }),
  isActive: boolean('is_active').notNull().default(false), // Whether label is currently active
  activeFrom: timestamp('active_from', { withTimezone: true }).notNull().defaultNow(), // When label was activated
  activeTo: timestamp('active_to', { withTimezone: true }), // When label was deactivated (null if currently active)
  activatedBy: uuid('activated_by')
    .notNull()
    .references(() => users.id), // User who activated it
  deactivatedBy: uuid('deactivated_by').references(() => users.id), // User who deactivated it (null if currently active)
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
  activatedByUser: one(users, {
    fields: [taskLabelToggles.activatedBy],
    references: [users.id],
    relationName: 'activatedBy',
  }),
  deactivatedByUser: one(users, {
    fields: [taskLabelToggles.deactivatedBy],
    references: [users.id],
    relationName: 'deactivatedBy',
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type ProjectLabelToggle = typeof projectLabelToggles.$inferSelect;
export type InsertProjectLabelToggle = typeof projectLabelToggles.$inferInsert;

export type TaskLabelToggle = typeof taskLabelToggles.$inferSelect;
export type InsertTaskLabelToggle = typeof taskLabelToggles.$inferInsert;
