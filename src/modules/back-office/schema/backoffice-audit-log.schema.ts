import { pgTable, uuid, text, timestamp, jsonb, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { backofficeUsers } from './backoffice-user.schema';

/**
 * Back-office audit logs table
 *
 * Attribution for every action taken by an OfficeSync staff member in the back
 * office (EPIC-06, STORY-028). The actor is always a `backoffice_users` row, never a
 * `users` row — `audit_logs` cannot carry these rows (see ADR-001 /
 * schemas/backoffice-audit-logs.md). The customer-facing `audit_logs` is untouched.
 *
 * Not tenant-scoped: `tenant_id` is data (null = cross-tenant read), not a security
 * boundary, so no query against this table filters by the request's active tenant.
 */
export const backofficeAuditLogs = pgTable(
  'backoffice_audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // No onDelete — staff rows are soft-deleted, never removed.
    actorBackofficeUserId: uuid('actor_backoffice_user_id')
      .notNull()
      .references(() => backofficeUsers.id),
    // SET NULL, not CASCADE: deleting a tenant must not erase the record that staff
    // looked at that tenant's billing data.
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entityType: text('entity_type'),
    entityId: uuid('entity_id'),
    route: text('route'),
    // jsonb (not text, unlike audit_logs.context) — this table is written on every
    // request. Never payloads, tokens, or card data.
    context: jsonb('context').$type<Record<string, unknown>>(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    actorCreatedIdx: index('backoffice_audit_logs_actor_created_idx').on(
      table.actorBackofficeUserId,
      table.createdAt.desc(),
    ),
    tenantCreatedIdx: index('backoffice_audit_logs_tenant_created_idx').on(table.tenantId, table.createdAt.desc()),
    actionIdx: index('backoffice_audit_logs_action_idx').on(table.action),
  }),
);

/**
 * Back-office audit logs relations
 */
export const backofficeAuditLogsRelations = relations(backofficeAuditLogs, ({ one }) => ({
  actor: one(backofficeUsers, {
    fields: [backofficeAuditLogs.actorBackofficeUserId],
    references: [backofficeUsers.id],
  }),
  tenant: one(tenants, {
    fields: [backofficeAuditLogs.tenantId],
    references: [tenants.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type BackofficeAuditLog = typeof backofficeAuditLogs.$inferSelect;
export type InsertBackofficeAuditLog = typeof backofficeAuditLogs.$inferInsert;
