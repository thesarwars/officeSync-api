import { pgTable, uuid, timestamp, pgEnum, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { users } from '../../user/schema/user.schema';

/**
 * Per-workspace role. Supersedes `users.role` as the source of truth for a
 * user's role within a given workspace (tenant). Adds `guest` for EPIC-02.
 */
export const workspaceMemberRoleEnum = pgEnum('workspace_member_role', [
  'owner',
  'admin',
  'manager',
  'member',
  'guest',
]);

/**
 * Membership lifecycle. `invited` covers a pending invite acceptance;
 * `removed` is used alongside `deleted_at` when a member leaves or is removed.
 */
export const workspaceMemberStatusEnum = pgEnum('workspace_member_status', ['active', 'invited', 'removed']);

/**
 * Workspace members table
 * Junction table for the user × workspace (tenant) relationship, carrying the
 * user's role within that workspace. Mirrors the `team_members` pattern.
 */
export const workspaceMembers = pgTable(
  'workspace_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: workspaceMemberRoleEnum('role').notNull().default('member'),
    status: workspaceMemberStatusEnum('status').notNull().default('active'),
    invitedBy: uuid('invited_by').references(() => users.id),
    joinedAt: timestamp('joined_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    // One membership per user per workspace; also the ON CONFLICT target for the backfill upsert.
    tenantUserUnique: uniqueIndex('workspace_members_tenant_user_unique').on(table.tenantId, table.userId),
    userIdx: index('workspace_members_user_idx').on(table.userId),
    tenantIdx: index('workspace_members_tenant_idx').on(table.tenantId),
    // Enforce the "own at most one workspace" cap at the DB level, as a race-proof backstop to the
    // service-layer count (a concurrent double-create can't produce two active owner memberships).
    oneOwnerPerUser: uniqueIndex('workspace_members_one_owner_per_user')
      .on(table.userId)
      .where(sql`role = 'owner' AND deleted_at IS NULL`),
  }),
);

/**
 * Workspace member relations
 */
export const workspaceMembersRelations = relations(workspaceMembers, ({ one }) => ({
  tenant: one(tenants, {
    fields: [workspaceMembers.tenantId],
    references: [tenants.id],
  }),
  user: one(users, {
    fields: [workspaceMembers.userId],
    references: [users.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type WorkspaceMember = typeof workspaceMembers.$inferSelect;
export type InsertWorkspaceMember = typeof workspaceMembers.$inferInsert;
