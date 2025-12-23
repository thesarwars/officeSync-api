import { pgTable, uuid, text, timestamp, pgEnum, uniqueIndex } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { users } from '../../user/schema/user.schema';

/**
 * Integration type enum
 */
export const integrationTypeEnum = pgEnum('integration_type', ['ms_outlook']);

/**
 * Integration status enum
 */
export const integrationStatusEnum = pgEnum('integration_status', ['connected', 'revoked']);

/**
 * Integrations table
 * Stores integration configurations for external services
 */
export const integrations = pgTable(
  'integrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: integrationTypeEnum('type').notNull(),
    status: integrationStatusEnum('status').notNull().default('connected'),
    scopes: text('scopes').array().notNull(),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => {
    return {
      userTypeUnique: uniqueIndex('integrations_user_type_unique').on(table.userId, table.type),
    };
  },
);

/**
 * Integrations relations
 */
export const integrationsRelations = relations(integrations, ({ one }) => ({
  tenant: one(tenants, {
    fields: [integrations.tenantId],
    references: [tenants.id],
  }),
  user: one(users, {
    fields: [integrations.userId],
    references: [users.id],
  }),
}));

/**
 * Token provider enum
 */
export const tokenProviderEnum = pgEnum('token_provider', ['microsoft']);

/**
 * Tokens table
 * Stores encrypted OAuth tokens for integrations
 */
export const tokens = pgTable(
  'tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: tokenProviderEnum('provider').notNull(),
    homeAccountId: text('home_account_id').notNull(),
    tokenCacheEnc: text('token_cache_enc').notNull(),
    scopes: text('scopes').array().notNull().default([]),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    userIdProviderUnique: uniqueIndex('tokens_user_id_provider_unique')
      .on(table.userId, table.provider)
      .where(sql`${table.deletedAt} IS NULL`),
  }),
);

/**
 * Tokens relations
 */
export const tokensRelations = relations(tokens, ({ one }) => ({
  user: one(users, {
    fields: [tokens.userId],
    references: [users.id],
  }),
}));

/**
 * Microsoft subscription status enum
 */
export const msSubscriptionStatusEnum = pgEnum('ms_subscription_status', ['active', 'expired']);

/**
 * Microsoft Graph subscriptions table
 * Stores webhook subscription details for Microsoft Graph API
 */
export const msSubscriptions = pgTable('ms_subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  resource: text('resource').notNull(),
  subscriptionId: text('subscription_id').notNull().unique(),
  clientState: text('client_state').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  status: msSubscriptionStatusEnum('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Microsoft subscriptions relations
 */
export const msSubscriptionsRelations = relations(msSubscriptions, ({ one }) => ({
  user: one(users, {
    fields: [msSubscriptions.userId],
    references: [users.id],
  }),
}));
