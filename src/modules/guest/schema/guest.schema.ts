import { pgTable, uuid, text, timestamp, pgEnum, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { users } from '../../user/schema/user.schema';
import { projects } from '../../project/schema/project.schema';

/** Guest access level. Only `read` for now; the enum leaves room for future levels. */
export const guestAccessLevelEnum = pgEnum('guest_access_level', ['read']);

/** Purpose of a guest auth token. Only `login` today; extensible. */
export const guestAuthPurposeEnum = pgEnum('guest_auth_purpose', ['login']);

/**
 * Guest project access (EPIC-02)
 *
 * Scopes a `guest`-role member to specific project(s) within a workspace. A
 * guest sees only the projects they hold an active (non-deleted) grant for, and
 * those projects' tasks/notes/comments/files — nothing else in the workspace.
 * Revoking is a soft delete so history survives. Tenant-scoped like every other
 * table (KAD-02: RLS stays off; scoping is explicit).
 */
export const guestProjectAccess = pgTable(
  'guest_project_access',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    access: guestAccessLevelEnum('access').notNull().default('read'),
    grantedBy: uuid('granted_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    // One grant row per (user, project); revoke/re-grant reuses it rather than duplicating.
    userProjectUnique: uniqueIndex('guest_project_access_user_project_unique').on(table.userId, table.projectId),
    userTenantIdx: index('guest_project_access_user_tenant_idx').on(table.userId, table.tenantId),
    projectIdx: index('guest_project_access_project_idx').on(table.projectId),
  }),
);

export const guestProjectAccessRelations = relations(guestProjectAccess, ({ one }) => ({
  tenant: one(tenants, { fields: [guestProjectAccess.tenantId], references: [tenants.id] }),
  user: one(users, { fields: [guestProjectAccess.userId], references: [users.id] }),
  project: one(projects, { fields: [guestProjectAccess.projectId], references: [projects.id] }),
}));

/**
 * Guest auth tokens (EPIC-02, STORY-014)
 *
 * Backs the passwordless magic-link login. Only the SHA-256 of the raw token is
 * stored (`tokenHash`); the raw token is emailed and never persisted. Tokens are
 * single-use (`consumedAt`) and short-TTL (`expiresAt`). Mirrors the invite
 * token's hashed/single-use/TTL mechanics — no new pattern.
 */
export const guestAuthTokens = pgTable(
  'guest_auth_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    purpose: guestAuthPurposeEnum('purpose').notNull().default('login'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userIdx: index('guest_auth_tokens_user_idx').on(table.userId),
  }),
);

export const guestAuthTokensRelations = relations(guestAuthTokens, ({ one }) => ({
  user: one(users, { fields: [guestAuthTokens.userId], references: [users.id] }),
  tenant: one(tenants, { fields: [guestAuthTokens.tenantId], references: [tenants.id] }),
}));

export type GuestProjectAccess = typeof guestProjectAccess.$inferSelect;
export type InsertGuestProjectAccess = typeof guestProjectAccess.$inferInsert;
export type GuestAuthToken = typeof guestAuthTokens.$inferSelect;
export type InsertGuestAuthToken = typeof guestAuthTokens.$inferInsert;
