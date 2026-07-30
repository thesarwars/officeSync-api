import { ConfigService } from '@nestjs/config';
import { and, eq, isNull } from 'drizzle-orm';
import 'dotenv/config';

import { createDrizzleClient } from '../src/config/database.config';
import type { Database } from '../src/core/db';
import { isUniqueViolation } from '../src/common/utils/pg-error';
import { BACKOFFICE_ROLE_PERMISSIONS } from '../src/modules/back-office/backoffice-permissions.constants';
import {
  hashBackofficePassword,
  generateBackofficePassword,
  validateBackofficePassword,
} from '../src/modules/back-office/backoffice-password.util';
import { backofficeUsers, type BackofficeRole } from '../src/modules/back-office/schema/backoffice-user.schema';

/**
 * STORY-028 staff account CLI.
 *
 * Back-office staff are managed entirely out-of-band by this script — there is no
 * self-signup and no HTTP surface for staff CRUD in EPIC-06 (see ADR-001). Follows
 * `scripts/seed-plans.ts` for bootstrap style, DB client creation, and exit codes.
 *
 * Subcommands (dispatched on `process.argv[2]`, matching the `backoffice:*`
 * `package.json` scripts, which hardcode the subcommand ahead of user-supplied flags):
 *   create --email <e> --name <n> --role <r> [--password <p>]
 *   set-password --email <e> [--password <p>]
 *   set-role --email <e> --role <r>
 *   deactivate --email <e> [--activate]
 *   list
 */

const ROLE_LIST = Object.keys(BACKOFFICE_ROLE_PERMISSIONS).join(', ');

type Flags = Record<string, string | boolean>;

/** Minimal `--key value` / `--flag` parser — no dependency needed for 5 commands. */
function parseFlags(argv: string[]): Flags {
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function requireString(flags: Flags, key: string): string {
  const value = flags[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Missing required --${key} flag.`);
  }
  return value;
}

function normalizeEmail(flags: Flags): string {
  return requireString(flags, 'email').trim().toLowerCase();
}

function isBackofficeRole(role: string): role is BackofficeRole {
  return Object.hasOwn(BACKOFFICE_ROLE_PERMISSIONS, role);
}

function requireRole(flags: Flags): BackofficeRole {
  const role = requireString(flags, 'role');
  if (!isBackofficeRole(role)) {
    throw new Error(`Invalid --role '${role}'. Must be one of: ${ROLE_LIST}.`);
  }
  return role;
}

/**
 * Resolves the password to use: validates a supplied `--password` against the
 * shared policy (refusing a weak one), or generates one that always satisfies it.
 */
function resolvePassword(flags: Flags): { password: string; generated: boolean } {
  const supplied = flags.password;
  if (supplied === true) {
    throw new Error('--password requires a value.');
  }
  if (typeof supplied === 'string') {
    const result = validateBackofficePassword(supplied);
    if (!result.valid) {
      throw new Error(result.message);
    }
    return { password: supplied, generated: false };
  }
  return { password: generateBackofficePassword(), generated: true };
}

/** Prints a generated password exactly once, with an explicit "won't be shown again" warning. */
function printGeneratedPassword(email: string, password: string): void {
  console.log('');
  console.log(`Generated password for '${email}': ${password}`);
  console.log('Store this now — it will not be shown again.');
  console.log('');
}

async function findActiveByEmail(db: Database, email: string): Promise<{ id: string } | undefined> {
  const [row] = await db
    .select({ id: backofficeUsers.id })
    .from(backofficeUsers)
    .where(and(eq(backofficeUsers.email, email), isNull(backofficeUsers.deletedAt)))
    .limit(1);
  return row;
}

async function requireActiveByEmail(db: Database, email: string): Promise<{ id: string }> {
  const existing = await findActiveByEmail(db, email);
  if (!existing) {
    throw new Error(`No back-office user found with email '${email}'.`);
  }
  return existing;
}

async function cmdCreate(db: Database, flags: Flags): Promise<void> {
  const email = normalizeEmail(flags);
  const fullName = requireString(flags, 'name');
  const role = requireRole(flags);
  const { password, generated } = resolvePassword(flags);
  const passwordHash = await hashBackofficePassword(password);

  try {
    await db.insert(backofficeUsers).values({
      email,
      passwordHash,
      fullName,
      role,
      passwordUpdatedAt: new Date(),
      mustChangePassword: generated,
    });
  } catch (err) {
    if (isUniqueViolation(err, 'backoffice_users_email_unique')) {
      throw new Error(`A back-office user with email '${email}' already exists.`);
    }
    throw err;
  }

  console.log(`Created back-office user '${email}' with role '${role}'.`);
  if (generated) {
    printGeneratedPassword(email, password);
  }
}

async function cmdSetPassword(db: Database, flags: Flags): Promise<void> {
  const email = normalizeEmail(flags);
  const existing = await requireActiveByEmail(db, email);
  const { password, generated } = resolvePassword(flags);
  const passwordHash = await hashBackofficePassword(password);

  await db
    .update(backofficeUsers)
    .set({
      passwordHash,
      passwordUpdatedAt: new Date(),
      failedLoginAttempts: 0,
      lockedUntil: null,
      mustChangePassword: generated,
    })
    .where(eq(backofficeUsers.id, existing.id));

  console.log(`Password updated for '${email}'.`);
  if (generated) {
    printGeneratedPassword(email, password);
  }
}

async function cmdSetRole(db: Database, flags: Flags): Promise<void> {
  const email = normalizeEmail(flags);
  const role = requireRole(flags);
  const existing = await requireActiveByEmail(db, email);

  await db.update(backofficeUsers).set({ role }).where(eq(backofficeUsers.id, existing.id));

  console.log(`Role for '${email}' set to '${role}'.`);
}

async function cmdDeactivate(db: Database, flags: Flags): Promise<void> {
  const email = normalizeEmail(flags);
  const activate = flags.activate === true;
  const existing = await requireActiveByEmail(db, email);

  await db.update(backofficeUsers).set({ isActive: activate }).where(eq(backofficeUsers.id, existing.id));

  console.log(`${activate ? 'Activated' : 'Deactivated'} back-office user '${email}'.`);
}

async function cmdList(db: Database): Promise<void> {
  const rows = await db
    .select({
      email: backofficeUsers.email,
      fullName: backofficeUsers.fullName,
      role: backofficeUsers.role,
      isActive: backofficeUsers.isActive,
      mfaEnabled: backofficeUsers.mfaEnabled,
      lastLoginAt: backofficeUsers.lastLoginAt,
      createdAt: backofficeUsers.createdAt,
    })
    .from(backofficeUsers)
    .where(isNull(backofficeUsers.deletedAt))
    .orderBy(backofficeUsers.email);

  if (rows.length === 0) {
    console.log('No back-office users found.');
    return;
  }

  // Only the columns above are selected — password_hash and mfa_secret are never
  // read from the DB by this command, let alone printed.
  console.table(
    rows.map((row) => ({
      email: row.email,
      full_name: row.fullName,
      role: row.role,
      is_active: row.isActive,
      mfa_enabled: row.mfaEnabled,
      last_login_at: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
      created_at: row.createdAt.toISOString(),
    })),
  );
}

async function dispatch(db: Database, command: string | undefined, flags: Flags): Promise<void> {
  switch (command) {
    case 'create':
      return cmdCreate(db, flags);
    case 'set-password':
      return cmdSetPassword(db, flags);
    case 'set-role':
      return cmdSetRole(db, flags);
    case 'deactivate':
      return cmdDeactivate(db, flags);
    case 'list':
      return cmdList(db);
    default:
      throw new Error(
        `Unknown command '${String(command)}'. Expected one of: create, set-password, set-role, deactivate, list.`,
      );
  }
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const flags = parseFlags(process.argv.slice(3));
  const db = createDrizzleClient(new ConfigService());

  try {
    await dispatch(db, command, flags);
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
