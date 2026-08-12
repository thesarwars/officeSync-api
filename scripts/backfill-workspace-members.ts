import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import 'dotenv/config';

import { createDrizzleClient } from '../src/config/database.config';
import type { Database } from '../src/core/db';

export interface BackfillResult {
  membershipsInserted: number;
  usersUpdated: number;
}

/**
 * STORY-007 backfill: give every existing user exactly one workspace membership
 * (derived from users.tenant_id / users.role) and point
 * users.last_active_workspace_id at their current tenant, so single-workspace
 * users keep landing in the same workspace after the multi-workspace change.
 *
 * Idempotent by construction:
 *  - the insert is ON CONFLICT DO NOTHING, so re-running adds nothing and never
 *    touches an existing (possibly edited) membership. The target is left bare
 *    so the partial one-owner-per-user index also absorbs rather than throws;
 *  - the update only rewrites rows whose value would actually change.
 * Users with a NULL tenant_id (onboarding incomplete) or a soft-deleted user row
 * are skipped by design.
 *
 * Since 2026-08-12 this also ships as migration `drizzle/0028_backfill_workspace_members.sql`,
 * because running the migration chain alone used to leave every pre-existing user
 * without a membership — and therefore locked out by `TenantGuard` on every request
 * after a successful sign-in. Keep the two in sync; this copy remains for re-running
 * the backfill on demand and as the integration test's entry point.
 *
 * Exported so the integration test and the CLI runner share one code path.
 */
export async function backfillWorkspaceMembers(db: Database): Promise<BackfillResult> {
  const inserted = await db.execute(sql`
    INSERT INTO workspace_members (tenant_id, user_id, role, status, joined_at)
    SELECT u.tenant_id,
           u.id,
           u.role::text::workspace_member_role,
           'active'::workspace_member_status,
           u.created_at
    FROM users u
    WHERE u.tenant_id IS NOT NULL
      AND u.deleted_at IS NULL
    ON CONFLICT DO NOTHING
  `);

  const updated = await db.execute(sql`
    UPDATE users
    SET last_active_workspace_id = tenant_id
    WHERE tenant_id IS NOT NULL
      AND deleted_at IS NULL
      AND last_active_workspace_id IS DISTINCT FROM tenant_id
  `);

  return {
    membershipsInserted: inserted.rowCount ?? 0,
    usersUpdated: updated.rowCount ?? 0,
  };
}

async function main(): Promise<void> {
  const db = createDrizzleClient(new ConfigService());
  try {
    console.log('Backfilling workspace_members from users...');
    const result = await backfillWorkspaceMembers(db);
    console.log(`Inserted ${result.membershipsInserted} membership row(s) (existing rows untouched).`);
    console.log(`Set last_active_workspace_id on ${result.usersUpdated} user(s).`);
    console.log('\nBackfill completed successfully!');
    process.exit(0);
  } catch (error) {
    console.error('Backfill failed:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
