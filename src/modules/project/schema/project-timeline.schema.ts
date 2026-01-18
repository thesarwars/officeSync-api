import { pgTable, uuid, text, timestamp, pgEnum } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { projects } from './project.schema';
import { users } from '../../user/schema/user.schema';

/**
 * Timeline event type enum
 */
export const timelineEventTypeEnum = pgEnum('timeline_event_type', [
  'project.update',
  'project.comment',
  'project.note',
  'project.file',
  'project.task.created',
]);

/**
 * Project Timeline Table
 * Denormalized timeline events for fast querying
 * 
 * Design decisions:
 * - Stores minimal data needed for timeline display
 * - Entity details fetched on-demand from source tables
 * - Indexed for fast project-based queries
 * - Soft deletion supported
 * - Populated via application events or background worker
 */
export const projectTimelines = pgTable('project_timelines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  
  // Event classification
  eventType: timelineEventTypeEnum('event_type').notNull(),
  
  // Reference to source entity
  entityType: text('entity_type').notNull(), // 'project_update', 'comment', 'note', 'file', 'task'
  entityId: uuid('entity_id').notNull(), // ID of the source record
  
  // Actor (creator/author) - denormalized for performance
  actorId: uuid('actor_id')
    .notNull()
    .references(() => users.id),
  
  // Event timestamp (denormalized from source for sorting)
  eventTimestamp: timestamp('event_timestamp', { withTimezone: true }).notNull(),
  
  // Standard timestamps
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Relations
 */
export const projectTimelinesRelations = relations(projectTimelines, ({ one }) => ({
  tenant: one(tenants, {
    fields: [projectTimelines.tenantId],
    references: [tenants.id],
  }),
  project: one(projects, {
    fields: [projectTimelines.projectId],
    references: [projects.id],
  }),
  actor: one(users, {
    fields: [projectTimelines.actorId],
    references: [users.id],
  }),
}));

/**
 * Type inference
 */
export type ProjectTimeline = typeof projectTimelines.$inferSelect;
export type InsertProjectTimeline = typeof projectTimelines.$inferInsert;
