import { pgTable, uuid, text, timestamp, pgEnum, jsonb, boolean, index, integer } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';
import { users } from '../../user/schema/user.schema';

/**
 * Chat scope type enum
 * Defines the context in which a chat exists
 */
export const chatScopeTypeEnum = pgEnum('chat_scope_type', ['project', 'task', 'direct', 'group', 'team']);

/**
 * Chat type enum
 * Distinguishes between direct (1-on-1) and group chats
 */
export const chatTypeEnum = pgEnum('chat_type', ['direct', 'group']);

/**
 * Chats table
 * Stores chat room/channel information
 *
 * Design notes:
 * - Direct chats: 1-on-1 conversations between two users
 * - Group chats: Multi-user conversations (2+ participants)
 * - Scoped chats: Attached to project/task/team context
 * - lastMessageAt and lastMessagePreview enable efficient chat list sorting and display
 */
export const chats = pgTable(
  'chats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),

    // Chat classification
    type: chatTypeEnum('type').notNull(), // 'direct' or 'group'
    scopeType: chatScopeTypeEnum('scope_type').notNull(), // Context: project, task, direct, group, team
    scopeId: uuid('scope_id'), // References project, task, or team ID (null for direct/group)

    // Creator and metadata
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    name: text('name'), // Group name (for group chats only)
    avatar: text('avatar'), // Group avatar URL (for group chats only)
    description: text('description'), // Group description (optional)

    // Message tracking for chat list UI
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }), // Last message timestamp
    lastMessagePreview: text('last_message_preview'), // Snippet of last message (first 100 chars)
    lastMessageSenderId: uuid('last_message_sender_id').references(() => users.id), // Who sent last message

    // Additional metadata (future extensions)
    metadata: jsonb('metadata').$type<{
      isArchived?: boolean; // Soft archive flag
      pinnedMessageId?: string; // Pinned message ID
      customSettings?: Record<string, any>; // Extensibility
    }>(),

    // Timestamps
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    // Indexes for performance
    tenantIdIdx: index('chats_tenant_id_idx').on(table.tenantId),
    scopeIdx: index('chats_scope_idx').on(table.scopeType, table.scopeId),
    lastMessageAtIdx: index('chats_last_message_at_idx').on(table.lastMessageAt),
  }),
);

/**
 * Chat participants table
 * Stores per-user chat settings and tracking
 *
 * Why separate table:
 * - Easy to query "all chats for user"
 * - Per-participant settings (mute, last read timestamp)
 * - Efficient unread count queries
 * - Clean participant add/remove operations
 */
export const chatParticipants = pgTable(
  'chat_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    // Participant state
    lastReadAt: timestamp('last_read_at', { withTimezone: true }), // Last time user read messages
    lastReadMessageId: uuid('last_read_message_id'), // Last message user read (for precise tracking)
    isMuted: boolean('is_muted').notNull().default(false), // User muted this chat
    isPinned: boolean('is_pinned').notNull().default(false), // User pinned this chat
    isArchived: boolean('is_archived').notNull().default(false), // User archived this chat

    // Admin/role tracking (for group chats)
    isAdmin: boolean('is_admin').notNull().default(false), // Can add/remove participants, change settings

    // Timestamps
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp('left_at', { withTimezone: true }), // When user left the chat (for history)
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    // Indexes for performance
    chatIdIdx: index('chat_participants_chat_id_idx').on(table.chatId),
    userIdIdx: index('chat_participants_user_id_idx').on(table.userId),
    chatUserIdx: index('chat_participants_chat_user_idx').on(table.chatId, table.userId), // Composite for lookups
  }),
);

/**
 * Chat messages table
 * Stores individual messages within chats
 *
 * Design notes:
 * - clientId enables deduplication for optimistic updates
 * - deliveredTo and readBy as arrays are fine for small-medium chats (<100 participants)
 * - For very large chats (>100 participants), consider separate receipt tables
 * - Attachments reference file IDs from files table
 */
export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => users.id),

    // Message content
    body: text('body').notNull(), // Message text (supports emojis in UTF-8)
    attachments: uuid('attachments').array().default([]), // File IDs from files table

    // Client-side tracking (for deduplication and optimistic updates)
    clientId: text('client_id'), // Client-generated unique ID (UUID)

    // Delivery and read tracking
    deliveredTo: uuid('delivered_to').array().default([]), // User IDs who received the message
    readBy: uuid('read_by').array().default([]), // User IDs who read the message

    // Reply/thread support
    replyToMessageId: uuid('reply_to_message_id').references(() => chatMessages.id), // Message being replied to

    // Edit tracking
    isEdited: boolean('is_edited').notNull().default(false), // Flag for edited messages
    editedAt: timestamp('edited_at', { withTimezone: true }), // When message was last edited

    // Additional metadata (reactions, etc.)
    metadata: jsonb('metadata').$type<{
      mentions?: string[]; // User IDs mentioned in message
      reactions?: Record<string, string[]>; // { emoji: [userIds] }
      linkPreviews?: Array<{ url: string; title?: string; description?: string; image?: string }>;
    }>(),

    // Timestamps
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    // Indexes for performance
    chatIdCreatedAtIdx: index('chat_messages_chat_id_created_at_idx').on(table.chatId, table.createdAt), // Message pagination
    senderIdIdx: index('chat_messages_sender_id_idx').on(table.senderId),
    clientIdIdx: index('chat_messages_client_id_idx').on(table.clientId), // Deduplication lookups
    replyToIdx: index('chat_messages_reply_to_idx').on(table.replyToMessageId), // Thread queries
  }),
);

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
  lastMessageSender: one(users, {
    fields: [chats.lastMessageSenderId],
    references: [users.id],
  }),
  messages: many(chatMessages),
  participants: many(chatParticipants),
}));

/**
 * Chat participants relations
 */
export const chatParticipantsRelations = relations(chatParticipants, ({ one }) => ({
  chat: one(chats, {
    fields: [chatParticipants.chatId],
    references: [chats.id],
  }),
  user: one(users, {
    fields: [chatParticipants.userId],
    references: [users.id],
  }),
}));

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
  replyTo: one(chatMessages, {
    fields: [chatMessages.replyToMessageId],
    references: [chatMessages.id],
  }),
}));

/**
 * Type exports for TypeScript
 */
export type Chat = typeof chats.$inferSelect;
export type NewChat = typeof chats.$inferInsert;
export type ChatParticipant = typeof chatParticipants.$inferSelect;
export type NewChatParticipant = typeof chatParticipants.$inferInsert;
export type ChatMessage = typeof chatMessages.$inferSelect;
export type NewChatMessage = typeof chatMessages.$inferInsert;
