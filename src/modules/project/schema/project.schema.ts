import { pgTable, uuid, text, timestamp, real, date, pgEnum, integer } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { teams } from '../../team/schema/team.schema';
import { users } from '../../user/schema/user.schema';
import { projectStatuses } from '../../settings/schema/settings.schema';

/**
 * Priority enum (shared across projects and tasks)
 */
export const priorityEnum = pgEnum('priority', ['low', 'medium', 'high']);

/**
 * Projects table
 * Stores project information and metadata
 */
export const projects = pgTable('projects', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  icon: text('icon'),
  name: text('name').notNull(),
  identifier: text('identifier').notNull(), // Editable short code (e.g., 'MT' for 'Misc. Tasks')
  statusId: uuid('status_id').references(() => projectStatuses.id, { onDelete: 'set null' }), // FK to project_statuses (kanban stage)
  teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
  leadId: uuid('lead_id').references(() => users.id, { onDelete: 'set null' }),
  assignees: uuid('assignees').array().notNull().default([]),
  priority: priorityEnum('priority').notNull().default('medium'),
  budget: real('budget'),
  shortSummary: text('short_summary'), // Short description
  description: text('description'),
  startDate: date('start_date'),
  endDate: date('end_date'),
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
 * Projects relations
 */
export const projectsRelations = relations(projects, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [projects.tenantId],
    references: [tenants.id],
  }),
  status: one(projectStatuses, {
    fields: [projects.statusId],
    references: [projectStatuses.id],
  }),
  team: one(teams, {
    fields: [projects.teamId],
    references: [teams.id],
  }),
  lead: one(users, {
    fields: [projects.leadId],
    references: [users.id],
  }),
  creator: one(users, {
    fields: [projects.createdBy],
    references: [users.id],
  }),
  emails: many(projectEmails),
}));

/**
 * Project emails table
 * Links email conversations to projects
 */
export const projectEmails = pgTable('project_emails', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  conversationId: text('conversation_id').notNull(),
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
 * Project emails relations
 */
export const projectEmailsRelations = relations(projectEmails, ({ one }) => ({
  project: one(projects, {
    fields: [projectEmails.projectId],
    references: [projects.id],
  }),
  linkedByUser: one(users, {
    fields: [projectEmails.linkedBy],
    references: [users.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type Project = typeof projects.$inferSelect;
export type InsertProject = typeof projects.$inferInsert;

export type ProjectEmail = typeof projectEmails.$inferSelect;
export type InsertProjectEmail = typeof projectEmails.$inferInsert;
