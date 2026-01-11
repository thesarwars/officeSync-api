import { pgTable, uuid, text, timestamp, bigint, pgEnum, jsonb } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { users } from '../../user/schema/user.schema';
import { projects } from '../../project/schema/project.schema';
import { tasks } from '../../task/schema/task.schema';
import { projectUpdateTypes } from '../../settings/schema/settings.schema';

/**
 * Entity type enum for content (comments, notes, activities)
 */
export const contentEntityTypeEnum = pgEnum('content_entity_type', ['project', 'task', 'note']);

/**
 * Comments table
 * Stores comments on projects and tasks
 */
export const comments = pgTable('comments', {
  id: uuid('id').primaryKey().defaultRandom(),
  entityType: contentEntityTypeEnum('entity_type').notNull(),
  entityId: uuid('entity_id').notNull(),
  authorId: uuid('author_id')
    .notNull()
    .references(() => users.id),
  parentId: uuid('parent_id'), // For threaded replies
  body: text('body').notNull(),
  mentions: uuid('mentions').array().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Comments relations
 */
export const commentsRelations = relations(comments, ({ one, many }) => ({
  author: one(users, {
    fields: [comments.authorId],
    references: [users.id],
  }),
  parent: one(comments, {
    fields: [comments.parentId],
    references: [comments.id],
  }),
  replies: many(comments),
  project: one(projects, {
    fields: [comments.entityId],
    references: [projects.id],
  }),
  task: one(tasks, {
    fields: [comments.entityId],
    references: [tasks.id],
  }),
}));

/**
 * Notes table
 * Stores notes on projects, tasks, or standalone
 */
export const notes = pgTable('notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  entityType: contentEntityTypeEnum('entity_type'),
  entityId: uuid('entity_id'),
  authorId: uuid('author_id')
    .notNull()
    .references(() => users.id),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Notes relations
 */
export const notesRelations = relations(notes, ({ one }) => ({
  author: one(users, {
    fields: [notes.authorId],
    references: [users.id],
  }),
  project: one(projects, {
    fields: [notes.entityId],
    references: [projects.id],
  }),
  task: one(tasks, {
    fields: [notes.entityId],
    references: [tasks.id],
  }),
}));

/**
 * File source enum
 */
export const fileSourceEnum = pgEnum('file_source', ['chat', 'project', 'task', 'project_update', 'other']);

/**
 * Files table
 * Stores file metadata for uploads
 */
export const files = pgTable('files', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  uploaderId: uuid('uploader_id')
    .notNull()
    .references(() => users.id),
  originalName: text('original_name'),
  url: text('url').notNull(),
  key: text('key').notNull(),
  bucket: text('bucket').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  mimeType: text('mime_type').notNull(),
  metadata: jsonb('metadata').$type<Record<string, any>>(),
  projectId: uuid('project_id').references(() => projects.id, {
    onDelete: 'set null',
  }),
  taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
  chatId: uuid('chat_id'),
  projectUpdateId: uuid('project_update_id').references(() => projectUpdates.id, {
    onDelete: 'set null',
  }),
  source: fileSourceEnum('source'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Files relations
 */
export const filesRelations = relations(files, ({ one }) => ({
  tenant: one(tenants, {
    fields: [files.tenantId],
    references: [tenants.id],
  }),
  uploader: one(users, {
    fields: [files.uploaderId],
    references: [users.id],
  }),
  project: one(projects, {
    fields: [files.projectId],
    references: [projects.id],
  }),
  task: one(tasks, {
    fields: [files.taskId],
    references: [tasks.id],
  }),
  projectUpdate: one(projectUpdates, {
    fields: [files.projectUpdateId],
    references: [projectUpdates.id],
  }),
}));

/**
 * Activities table
 * Append-only log of all actions on projects and tasks
 */
export const activities = pgTable('activities', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  entityType: contentEntityTypeEnum('entity_type').notNull(),
  entityId: uuid('entity_id').notNull(),
  action: text('action').notNull(),
  actorId: uuid('actor_id')
    .notNull()
    .references(() => users.id),
  payload: jsonb('payload').$type<Record<string, any>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Activities relations
 */
export const activitiesRelations = relations(activities, ({ one }) => ({
  tenant: one(tenants, {
    fields: [activities.tenantId],
    references: [tenants.id],
  }),
  actor: one(users, {
    fields: [activities.actorId],
    references: [users.id],
  }),
  project: one(projects, {
    fields: [activities.entityId],
    references: [projects.id],
  }),
  task: one(tasks, {
    fields: [activities.entityId],
    references: [tasks.id],
  }),
}));

/**
 * Project updates table
 * Stores actual update posts made by users on projects
 */
export const projectUpdates = pgTable('project_updates', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  updateTypeId: uuid('update_type_id')
    .notNull()
    .references(() => projectUpdateTypes.id, { onDelete: 'restrict' }),
  authorId: uuid('author_id')
    .notNull()
    .references(() => users.id),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Project updates relations
 */
export const projectUpdatesRelations = relations(projectUpdates, ({ one, many }) => ({
  project: one(projects, {
    fields: [projectUpdates.projectId],
    references: [projects.id],
  }),
  updateType: one(projectUpdateTypes, {
    fields: [projectUpdates.updateTypeId],
    references: [projectUpdateTypes.id],
  }),
  author: one(users, {
    fields: [projectUpdates.authorId],
    references: [users.id],
  }),
  files: many(files),
}));

/**
 * Type inference for inserts and selects
 */
export type Comment = typeof comments.$inferSelect;
export type InsertComment = typeof comments.$inferInsert;

export type Note = typeof notes.$inferSelect;
export type InsertNote = typeof notes.$inferInsert;

export type File = typeof files.$inferSelect;
export type InsertFile = typeof files.$inferInsert;

export type Activity = typeof activities.$inferSelect;
export type InsertActivity = typeof activities.$inferInsert;

export type ProjectUpdate = typeof projectUpdates.$inferSelect;
export type InsertProjectUpdate = typeof projectUpdates.$inferInsert;
