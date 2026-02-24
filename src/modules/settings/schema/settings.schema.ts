import { pgTable, uuid, text, timestamp, integer, boolean } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';

/**
 * Project statuses table
 * Defines kanban board stages for projects (tenant-wide defaults)
 */
export const projectStatuses = pgTable('project_statuses', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: text('color').notNull(),
  order: integer('order').notNull(), // Sortable order / column position in kanban board
  isDefault: boolean('is_default').notNull().default(false), // Only one can be default
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Project statuses relations
 */
export const projectStatusesRelations = relations(projectStatuses, ({ one }) => ({
  tenant: one(tenants, {
    fields: [projectStatuses.tenantId],
    references: [tenants.id],
  }),
}));

/**
 * Project update types table
 * Defines update types for projects (e.g., "On Track", "At Risk", "Blocked")
 */
export const projectUpdateTypes = pgTable('project_update_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  icon: text('icon'),
  color: text('color').notNull(),
  order: integer('order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Project update types relations
 */
export const projectUpdateTypesRelations = relations(projectUpdateTypes, ({ one }) => ({
  tenant: one(tenants, {
    fields: [projectUpdateTypes.tenantId],
    references: [tenants.id],
  }),
}));

/**
 * Project labels table
 * Defines labels for projects (tenant-wide defaults, e.g., "Budget Issue", "High Priority")
 */
export const projectLabels = pgTable('project_labels', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  icon: text('icon'),
  color: text('color').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Project labels relations
 */
export const projectLabelsRelations = relations(projectLabels, ({ one }) => ({
  tenant: one(tenants, {
    fields: [projectLabels.tenantId],
    references: [tenants.id],
  }),
}));

/**
 * Task statuses table
 * Defines kanban board stages for tasks (tenant-wide defaults)
 */
export const taskStatuses = pgTable('task_statuses', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: text('color').notNull(),
  order: integer('order').notNull(), // Sortable order / column position in kanban board
  isDefault: boolean('is_default').notNull().default(false), // Only one can be default
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Task statuses relations
 */
export const taskStatusesRelations = relations(taskStatuses, ({ one }) => ({
  tenant: one(tenants, {
    fields: [taskStatuses.tenantId],
    references: [tenants.id],
  }),
}));

/**
 * Task labels table
 * Defines labels for tasks (tenant-wide defaults, e.g., "Bug", "Feature", "Enhancement")
 */
export const taskLabels = pgTable('task_labels', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  icon: text('icon'),
  color: text('color').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Task labels relations
 */
export const taskLabelsRelations = relations(taskLabels, ({ one }) => ({
  tenant: one(tenants, {
    fields: [taskLabels.tenantId],
    references: [tenants.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type ProjectStatus = typeof projectStatuses.$inferSelect;
export type InsertProjectStatus = typeof projectStatuses.$inferInsert;

export type ProjectUpdateType = typeof projectUpdateTypes.$inferSelect;
export type InsertProjectUpdateType = typeof projectUpdateTypes.$inferInsert;

export type ProjectLabel = typeof projectLabels.$inferSelect;
export type InsertProjectLabel = typeof projectLabels.$inferInsert;

export type TaskStatus = typeof taskStatuses.$inferSelect;
export type InsertTaskStatus = typeof taskStatuses.$inferInsert;

export type TaskLabel = typeof taskLabels.$inferSelect;
export type InsertTaskLabel = typeof taskLabels.$inferInsert;
