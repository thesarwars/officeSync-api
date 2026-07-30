import { pgTable, uuid, text, timestamp, boolean, integer, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/**
 * Back-office staff role (EPIC-06, STORY-028). Single-column role; permissions come
 * from the static map in `backoffice-permissions.constants.ts`, never from a
 * `role_permissions` table. See ADR-001.
 */
export type BackofficeRole = 'super_admin' | 'support' | 'finance' | 'engineer' | 'read_only';

/**
 * Back-office users table
 *
 * Identities for OfficeSync internal staff (support, finance, engineering, admin).
 * Deliberately **not** linked to `users` — no `user_id`, no `granted_by`, no FK of any
 * kind into the customer application. See ADR-001 for why a separate identity exists.
 *
 * Not tenant-scoped: staff authority is global, so this table carries no `tenant_id`.
 */
export const backofficeUsers = pgTable(
  'backoffice_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Lowercased on every write and lookup (see ADR-001's CITEXT deviation note).
    // Uniqueness comes from the explicit `uniqueIndex` below, not `.unique()` here —
    // declaring both makes drizzle-kit emit a UNIQUE constraint *and* a CREATE UNIQUE
    // INDEX under the same name, and Postgres names a constraint's backing index after
    // the constraint, so the second statement collides and the migration aborts.
    email: text('email').notNull(),
    // Argon2id via @node-rs/argon2.
    passwordHash: text('password_hash').notNull(),
    fullName: text('full_name').notNull(),
    role: text('role').$type<BackofficeRole>().notNull(),
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    // Encrypted at rest with CryptoUtil.encrypt + TOKEN_ENCRYPTION_SECRET.
    mfaSecret: text('mfa_secret'),
    isActive: boolean('is_active').notNull().default(true),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    lastLoginIp: text('last_login_ip'),
    failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    passwordUpdatedAt: timestamp('password_updated_at', { withTimezone: true }),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    emailUnique: uniqueIndex('backoffice_users_email_unique').on(table.email),
    roleIdx: index('backoffice_users_role_idx').on(table.role),
    activeIdx: index('backoffice_users_active_idx')
      .on(table.isActive)
      .where(sql`is_active = true`),
  }),
);

/**
 * Type inference for inserts and selects
 */
export type BackofficeUser = typeof backofficeUsers.$inferSelect;
export type InsertBackofficeUser = typeof backofficeUsers.$inferInsert;
