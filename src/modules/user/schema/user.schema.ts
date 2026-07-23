import { pgTable, uuid, text, timestamp, pgEnum, jsonb } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';

/**
 * User role enum
 */
export const userRoleEnum = pgEnum('user_role', ['owner', 'admin', 'manager', 'member']);

/**
 * Users table
 * Stores user information including Microsoft account details
 */
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }), // Nullable until onboarding completes
  // Nullable for EPIC-01/02: guests authenticate by email (magic link), not Microsoft, so they have no
  // ms_user_id. Existing users all have one, so relaxing NOT NULL is non-breaking. The UNIQUE index stays —
  // Postgres treats multiple NULLs as distinct, so many guest rows with NULL are allowed.
  msUserId: text('ms_user_id').unique(),
  // The workspace to activate on next login ("default = last used"). Nullable; falls back to the user's
  // owned workspace or first membership. Legacy `tenant_id` is retained for backward compatibility.
  lastActiveWorkspaceId: uuid('last_active_workspace_id').references(() => tenants.id),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  avatarUrl: text('avatar_url'),
  role: userRoleEnum('role').notNull().default('member'),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * User relations
 */
export const usersRelations = relations(users, ({ one }) => ({
  tenant: one(tenants, {
    fields: [users.tenantId],
    references: [tenants.id],
  }),
  preferences: one(userPreferences, {
    fields: [users.id],
    references: [userPreferences.userId],
  }),
}));

/**
 * User preferences table
 * Stores user-specific settings and preferences
 */
export const userPreferences = pgTable('user_preferences', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  timezone: text('timezone').default('UTC'),
  signature: text('signature'),
  notifications: jsonb('notifications').$type<{
    email: boolean;
    push: boolean;
    mentions: boolean;
    tasks: boolean;
    calendar: boolean;
    reminders: boolean;
    newCommentsOnFiles: boolean;
    workspacePlanRenewal: boolean;
  }>(),
  uiSettings: jsonb('ui_settings').$type<{
    theme?: 'light' | 'dark' | 'system';
    language?: string;
    dateFormat?: string;
    timeFormat?: '12h' | '24h';
  }>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * User preferences relations
 */
export const userPreferencesRelations = relations(userPreferences, ({ one }) => ({
  user: one(users, {
    fields: [userPreferences.userId],
    references: [users.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

export type UserPreferences = typeof userPreferences.$inferSelect;
export type InsertUserPreferences = typeof userPreferences.$inferInsert;
