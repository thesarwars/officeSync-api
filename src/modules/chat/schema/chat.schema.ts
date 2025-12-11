import { pgTable, uuid, text, timestamp, pgEnum } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { users } from '../../user/schema/user.schema';

/**
 * Chat scope type enum
 */
export const chatScopeTypeEnum = pgEnum('chat_scope_type', ['project', 'task', 'direct', 'group', 'team']);

/**
 * Chats table
 * Stores chat room/channel information
 */
export const chats = pgTable('chats', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  scopeType: chatScopeTypeEnum('scope_type').notNull(),
  scopeId: uuid('scope_id'), // References project, task, or team ID
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  participants: uuid('participants').array().notNull(),
  metadata: text('metadata').$type<{
    name?: string;
    avatar?: string;
    description?: string;
  }>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Chats relations
 */
export const chatsRelations = relations(chats, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [chats.tenantId],
    references: [tenants.id],
  }),
  creator: one(users, {
    fields: [chats.createdBy],
    references: [users.id],
  }),
  messages: many(chatMessages),
}));

/**
 * Chat messages table
 * Stores individual messages within chats
 */
export const chatMessages = pgTable('chat_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  chatId: uuid('chat_id')
    .notNull()
    .references(() => chats.id, { onDelete: 'cascade' }),
  senderId: uuid('sender_id')
    .notNull()
    .references(() => users.id),
  body: text('body').notNull(),
  attachments: uuid('attachments').array(),
  deliveredTo: uuid('delivered_to').array(),
  readBy: uuid('read_by').array(),
  metadata: text('metadata').$type<{
    editedAt?: string;
    replyTo?: string;
  }>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Chat messages relations
 */
export const chatMessagesRelations = relations(chatMessages, ({ one }) => ({
  chat: one(chats, {
    fields: [chatMessages.chatId],
    references: [chats.id],
  }),
  sender: one(users, {
    fields: [chatMessages.senderId],
    references: [users.id],
  }),
}));
