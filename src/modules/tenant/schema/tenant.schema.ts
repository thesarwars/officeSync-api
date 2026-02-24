import { pgTable, uuid, text, timestamp, boolean, pgEnum, jsonb } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

/**
 * Tenant status enum
 * onboarding: Initial state when tenant is created, before onboarding completes
 * trial: Active trial period after onboarding
 * active: Paid subscription
 * cancelled: Subscription cancelled
 * suspended: Subscription suspended (payment issues, etc.)
 */
export const tenantStatusEnum = pgEnum('tenant_status', ['onboarding', 'trial', 'active', 'cancelled', 'suspended']);

/**
 * View preference enums
 */
export const projectViewEnum = pgEnum('project_view', ['list', 'grid', 'kanban', 'gantt']);
export const taskViewEnum = pgEnum('task_view', ['list', 'grid', 'kanban', 'gantt']);

/**
 * Tenants table
 * Stores organization/company information
 */
export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  companyType: text('company_type'),
  teamSize: text('team_size'),
  status: tenantStatusEnum('status').notNull().default('onboarding'),
  trialStartedAt: timestamp('trial_started_at', { withTimezone: true }),
  trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
  billingPlanId: uuid('billing_plan_id'),
  onboarded: boolean('onboarded').notNull().default(false),
  onboardedAt: timestamp('onboarded_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Tenant relations
 */
export const tenantsRelations = relations(tenants, ({ one }) => ({
  preferences: one(tenantPreferences, {
    fields: [tenants.id],
    references: [tenantPreferences.tenantId],
  }),
}));

/**
 * Tenant preferences table
 * Stores tenant-wide settings and configurations
 */
export const tenantPreferences = pgTable('tenant_preferences', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .unique()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  showTaskId: boolean('show_task_id').notNull().default(true),
  showTeamIdentifier: boolean('show_team_identifier').notNull().default(true),
  defaultProjectView: projectViewEnum('default_project_view').notNull().default('list'),
  defaultTaskView: taskViewEnum('default_task_view').notNull().default('kanban'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Tenant preferences relations
 */
export const tenantPreferencesRelations = relations(tenantPreferences, ({ one }) => ({
  tenant: one(tenants, {
    fields: [tenantPreferences.tenantId],
    references: [tenants.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type Tenant = typeof tenants.$inferSelect;
export type InsertTenant = typeof tenants.$inferInsert;

export type TenantPreferences = typeof tenantPreferences.$inferSelect;
export type InsertTenantPreferences = typeof tenantPreferences.$inferInsert;
