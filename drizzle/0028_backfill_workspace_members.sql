-- STORY-007 backfill, promoted from `scripts/backfill-workspace-members.ts` into the
-- migration chain (2026-08-12).
--
-- Why this is a migration and not a script. Migration 0020 created `workspace_members`
-- empty and left `users.tenant_id` / `users.role` in place. Since STORY-008, membership
-- — not `users.tenant_id` — is the authorization source of truth: `TenantGuard` calls
-- `getMembership()` on every request and rejects with "You are not an active member of
-- this workspace." when there is no active row.
--
-- Login does NOT fail in that state, which is what makes it so confusing. `generateTokens`
-- falls back to `active?.tenantId ?? user.tenantId`, so a user with no membership row
-- still gets a token carrying their legacy `users.tenant_id`. They sign in successfully
-- and then every subsequent request 403s.
--
-- So any database that ran `drizzle-kit migrate` without also running the npm script
-- locked out every pre-existing user. Putting the backfill here makes 0020 self-contained:
-- applying the migration chain is sufficient to keep working.
--
-- Idempotent, and safe to re-run over a database the script already backfilled:
--   - ON CONFLICT (tenant_id, user_id) DO NOTHING never touches an existing membership,
--     so a role edited since the backfill is preserved and a `removed` member is NOT
--     silently reactivated;
--   - the UPDATE only rewrites rows whose value would actually change.
-- Two classes of user are skipped by design: a NULL `tenant_id` (onboarding incomplete —
-- no workspace to be a member of yet), and a soft-deleted user (making them an *active*
-- member would resurrect them in every membership listing and seat count).
--
-- The role cast is total: `user_role` is ('owner','admin','manager','member'), a strict
-- subset of `workspace_member_role` ('owner','admin','manager','member','guest'). Guests
-- have never had a `users.role`, so none is produced here.
--
-- The conflict target is left bare rather than naming (tenant_id, user_id), so the partial
-- unique index added in 0021 (`workspace_members_one_owner_per_user`) is also absorbed
-- instead of aborting the migration. A backfill that skips a row is recoverable; one that
-- fails halfway through a deploy is not.

INSERT INTO workspace_members (tenant_id, user_id, role, status, joined_at)
SELECT u.tenant_id,
       u.id,
       u.role::text::workspace_member_role,
       'active'::workspace_member_status,
       u.created_at
FROM users u
WHERE u.tenant_id IS NOT NULL
  AND u.deleted_at IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- Point each user at their current workspace so single-workspace users land where they
-- always have. `resolveActiveWorkspace` prefers this over the owned/first fallback.
UPDATE users
SET last_active_workspace_id = tenant_id
WHERE tenant_id IS NOT NULL
  AND deleted_at IS NULL
  AND last_active_workspace_id IS DISTINCT FROM tenant_id;
