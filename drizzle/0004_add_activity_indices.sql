-- Migration: Add optimized indices for activity queries
-- Purpose: Improve performance for activity timeline queries with hundreds/thousands of logs

-- Index for fetching activities by entity (project/task) - most common query
-- Covers: tenant_id, entity_type, entity_id, created_at DESC
-- Usage: GET /projects/:id/activities, GET /tasks/:id/activities
CREATE INDEX IF NOT EXISTS "idx_activities_entity_timeline"
ON "activities" ("tenant_id", "entity_type", "entity_id", "created_at" DESC)
WHERE "deleted_at" IS NULL;

-- Index for filtering by actor
-- Covers: tenant_id, actor_id, created_at DESC
-- Usage: Filter activities by specific user
CREATE INDEX IF NOT EXISTS "idx_activities_actor_timeline"
ON "activities" ("tenant_id", "actor_id", "created_at" DESC)
WHERE "deleted_at" IS NULL;

-- Index for filtering by action type
-- Covers: tenant_id, action, created_at DESC
-- Usage: Filter activities by action type (e.g., only status_changed)
CREATE INDEX IF NOT EXISTS "idx_activities_action_timeline"
ON "activities" ("tenant_id", "action", "created_at" DESC)
WHERE "deleted_at" IS NULL;

-- Composite index for complex queries (entity + action)
-- Covers: tenant_id, entity_type, entity_id, action, created_at DESC
-- Usage: GET /projects/:id/activities?actionTypes=created,updated
CREATE INDEX IF NOT EXISTS "idx_activities_entity_action"
ON "activities" ("tenant_id", "entity_type", "entity_id", "action", "created_at" DESC)
WHERE "deleted_at" IS NULL;
