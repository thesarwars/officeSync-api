import { pgTable, uuid, text, timestamp, pgEnum, integer, boolean } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { teams, teamMemberRoleEnum } from '../../team/schema/team.schema';
import { users, userRoleEnum } from '../../user/schema/user.schema';

/**
 * Invite status enum
 */
export const inviteStatusEnum = pgEnum('invite_status', ['pending', 'accepted', 'cancelled', 'expired']);

/**
 * Invites table
 * Stores invitation details for new members
 */
export const invites = pgTable('invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  tenantRole: userRoleEnum('tenant_role').notNull().default('member'),
  teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
  teamRole: teamMemberRoleEnum('team_role'),
  inviterId: uuid('inviter_id')
    .notNull()
    .references(() => users.id),
  token: text('token').notNull().unique(),
  // Guest invites (EPIC-02): an audit record of a read-only, project-scoped guest
  // invite. Provisioning (workspace_members guest + guest_project_access) happens
  // at invite time; these columns record what was granted.
  isGuest: boolean('is_guest').notNull().default(false),
  projectIds: uuid('project_ids').array(),
  status: inviteStatusEnum('status').notNull().default('pending'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  emailSentCount: integer('email_sent_count').notNull().default(0),
  lastEmailSentAt: timestamp('last_email_sent_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Invites relations
 */
export const invitesRelations = relations(invites, ({ one }) => ({
  tenant: one(tenants, {
    fields: [invites.tenantId],
    references: [tenants.id],
  }),
  team: one(teams, {
    fields: [invites.teamId],
    references: [teams.id],
  }),
  inviter: one(users, {
    fields: [invites.inviterId],
    references: [users.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type Invite = typeof invites.$inferSelect;
export type InsertInvite = typeof invites.$inferInsert;
