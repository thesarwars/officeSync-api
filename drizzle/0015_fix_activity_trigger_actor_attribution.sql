-- Migration: Fix Activity Trigger Actor Attribution
-- Purpose: All update/delete triggers on projects and tasks were using NEW.created_by
--   as the actor_id, which always resolves to the original creator — not the user who
--   actually performed the change. This migration fixes every affected trigger to use
--   COALESCE(NEW.updated_by, NEW.created_by) so the actual actor is logged correctly.
--   The COALESCE gracefully falls back to created_by for any legacy rows where
--   updated_by has not yet been set.
--
-- Depends on: 0014_add_updated_by_to_projects_and_tasks.sql (adds the updated_by column)
--
-- Affected triggers:
--   - project_updated_trigger  (UPDATE on projects)
--   - project_deleted_trigger  (soft-DELETE on projects)
--   - task_updated_trigger     (UPDATE on tasks)
--   - task_deleted_trigger     (soft-DELETE on tasks)
--
-- NOT affected (already correct):
--   - project_created_trigger  (INSERT — created_by IS the actor)
--   - task_created_trigger     (INSERT — created_by IS the actor)
--   - comment/note/file/email triggers (use author_id, uploader_id, linked_by)
--   - label toggle triggers (use activated_by, deactivated_by)

-- ============================================================
-- Project Updated Trigger
-- ============================================================
CREATE OR REPLACE FUNCTION project_updated_trigger()
RETURNS TRIGGER AS $$
DECLARE
    v_actor_id UUID := COALESCE(NEW.updated_by, NEW.created_by);
BEGIN
    -- Skip if only updated_at/updated_by changed (no real field changes)
    IF OLD.updated_at != NEW.updated_at AND
       OLD.name = NEW.name AND
       OLD.status_id = NEW.status_id AND
       OLD.priority = NEW.priority AND
       OLD.lead_id = NEW.lead_id AND
       OLD.team_id = NEW.team_id AND
       OLD.assignees = NEW.assignees AND
       OLD.start_date = NEW.start_date AND
       OLD.end_date = NEW.end_date AND
       OLD.budget = NEW.budget THEN
        RETURN NEW;
    END IF;

    -- Status changed
    IF OLD.status_id IS DISTINCT FROM NEW.status_id THEN
        DECLARE
            old_status_name TEXT;
            new_status_name TEXT;
        BEGIN
            SELECT name INTO old_status_name FROM project_statuses WHERE id = OLD.status_id;
            SELECT name INTO new_status_name FROM project_statuses WHERE id = NEW.status_id;

            PERFORM log_activity(
                NEW.tenant_id,
                'project',
                NEW.id,
                'status_changed',
                v_actor_id,
                jsonb_build_object(
                    'field', 'status',
                    'oldValue', jsonb_build_object('id', OLD.status_id, 'name', old_status_name),
                    'newValue', jsonb_build_object('id', NEW.status_id, 'name', new_status_name)
                )
            );
        END;
    END IF;

    -- Priority changed
    IF OLD.priority IS DISTINCT FROM NEW.priority THEN
        PERFORM log_activity(
            NEW.tenant_id,
            'project',
            NEW.id,
            'priority_changed',
            v_actor_id,
            jsonb_build_object(
                'field', 'priority',
                'oldValue', OLD.priority,
                'newValue', NEW.priority
            )
        );
    END IF;

    -- Lead changed
    IF OLD.lead_id IS DISTINCT FROM NEW.lead_id THEN
        DECLARE
            old_lead_name TEXT;
            new_lead_name TEXT;
        BEGIN
            SELECT display_name INTO old_lead_name FROM users WHERE id = OLD.lead_id;
            SELECT display_name INTO new_lead_name FROM users WHERE id = NEW.lead_id;

            PERFORM log_activity(
                NEW.tenant_id,
                'project',
                NEW.id,
                'lead_changed',
                v_actor_id,
                jsonb_build_object(
                    'field', 'lead',
                    'oldValue', jsonb_build_object('id', OLD.lead_id, 'name', old_lead_name),
                    'newValue', jsonb_build_object('id', NEW.lead_id, 'name', new_lead_name)
                )
            );
        END;
    END IF;

    -- Team changed
    IF OLD.team_id IS DISTINCT FROM NEW.team_id THEN
        DECLARE
            old_team_name TEXT;
            new_team_name TEXT;
        BEGIN
            SELECT name INTO old_team_name FROM teams WHERE id = OLD.team_id;
            SELECT name INTO new_team_name FROM teams WHERE id = NEW.team_id;

            PERFORM log_activity(
                NEW.tenant_id,
                'project',
                NEW.id,
                'team_changed',
                v_actor_id,
                jsonb_build_object(
                    'field', 'team',
                    'oldValue', jsonb_build_object('id', OLD.team_id, 'name', old_team_name),
                    'newValue', jsonb_build_object('id', NEW.team_id, 'name', new_team_name)
                )
            );
        END;
    END IF;

    -- Assignees changed (array comparison)
    IF OLD.assignees IS DISTINCT FROM NEW.assignees THEN
        DECLARE
            added_assignees UUID[];
            removed_assignees UUID[];
            assignee UUID;
        BEGIN
            added_assignees := ARRAY(SELECT unnest(NEW.assignees) EXCEPT SELECT unnest(OLD.assignees));
            removed_assignees := ARRAY(SELECT unnest(OLD.assignees) EXCEPT SELECT unnest(NEW.assignees));

            FOREACH assignee IN ARRAY added_assignees
            LOOP
                DECLARE
                    user_name TEXT;
                BEGIN
                    SELECT display_name INTO user_name FROM users WHERE id = assignee;
                    PERFORM log_activity(
                        NEW.tenant_id,
                        'project',
                        NEW.id,
                        'assignee_added',
                        v_actor_id,
                        jsonb_build_object('user', jsonb_build_object('id', assignee, 'name', user_name))
                    );
                END;
            END LOOP;

            FOREACH assignee IN ARRAY removed_assignees
            LOOP
                DECLARE
                    user_name TEXT;
                BEGIN
                    SELECT display_name INTO user_name FROM users WHERE id = assignee;
                    PERFORM log_activity(
                        NEW.tenant_id,
                        'project',
                        NEW.id,
                        'assignee_removed',
                        v_actor_id,
                        jsonb_build_object('user', jsonb_build_object('id', assignee, 'name', user_name))
                    );
                END;
            END LOOP;
        END;
    END IF;

    -- Budget changed
    IF OLD.budget IS DISTINCT FROM NEW.budget THEN
        PERFORM log_activity(
            NEW.tenant_id,
            'project',
            NEW.id,
            'budget_changed',
            v_actor_id,
            jsonb_build_object(
                'field', 'budget',
                'oldValue', OLD.budget,
                'newValue', NEW.budget
            )
        );
    END IF;

    -- Dates changed
    IF OLD.start_date IS DISTINCT FROM NEW.start_date OR OLD.end_date IS DISTINCT FROM NEW.end_date THEN
        PERFORM log_activity(
            NEW.tenant_id,
            'project',
            NEW.id,
            'dates_changed',
            v_actor_id,
            jsonb_build_object(
                'field', 'dates',
                'oldValue', jsonb_build_object('startDate', OLD.start_date, 'endDate', OLD.end_date),
                'newValue', jsonb_build_object('startDate', NEW.start_date, 'endDate', NEW.end_date)
            )
        );
    END IF;

    -- Generic update if only name/description changed
    IF OLD.name != NEW.name OR OLD.description IS DISTINCT FROM NEW.description THEN
        PERFORM log_activity(
            NEW.tenant_id,
            'project',
            NEW.id,
            'updated',
            v_actor_id,
            jsonb_build_object(
                'changes', jsonb_build_object(
                    'name', CASE WHEN OLD.name != NEW.name THEN jsonb_build_object('oldValue', OLD.name, 'newValue', NEW.name) ELSE NULL END,
                    'description', CASE WHEN OLD.description IS DISTINCT FROM NEW.description THEN jsonb_build_object('oldValue', OLD.description, 'newValue', NEW.description) ELSE NULL END
                )
            )
        );
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- Project Deleted Trigger
-- ============================================================
CREATE OR REPLACE FUNCTION project_deleted_trigger()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
        PERFORM log_activity(
            NEW.tenant_id,
            'project',
            NEW.id,
            'deleted',
            COALESCE(NEW.updated_by, NEW.created_by),
            jsonb_build_object(
                'project', jsonb_build_object(
                    'id', NEW.id,
                    'name', NEW.name,
                    'identifier', NEW.identifier
                )
            )
        );
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- Task Updated Trigger
-- ============================================================
CREATE OR REPLACE FUNCTION task_updated_trigger()
RETURNS TRIGGER AS $$
DECLARE
    v_actor_id UUID := COALESCE(NEW.updated_by, NEW.created_by);
BEGIN
    IF OLD.status_id IS DISTINCT FROM NEW.status_id THEN
        DECLARE
            old_status_name TEXT;
            new_status_name TEXT;
        BEGIN
            SELECT name INTO old_status_name FROM task_statuses WHERE id = OLD.status_id;
            SELECT name INTO new_status_name FROM task_statuses WHERE id = NEW.status_id;

            PERFORM log_activity(
                NEW.tenant_id,
                'task',
                NEW.id,
                'status_changed',
                v_actor_id,
                jsonb_build_object(
                    'field', 'status',
                    'oldValue', jsonb_build_object('id', OLD.status_id, 'name', old_status_name),
                    'newValue', jsonb_build_object('id', NEW.status_id, 'name', new_status_name)
                )
            );
        END;
    END IF;

    IF OLD.priority IS DISTINCT FROM NEW.priority THEN
        PERFORM log_activity(NEW.tenant_id, 'task', NEW.id, 'priority_changed', v_actor_id,
            jsonb_build_object('field', 'priority', 'oldValue', OLD.priority, 'newValue', NEW.priority));
    END IF;

    -- Assignees changed
    IF OLD.assignees IS DISTINCT FROM NEW.assignees THEN
        DECLARE
            added UUID[];
            removed UUID[];
            assignee UUID;
        BEGIN
            added := ARRAY(SELECT unnest(NEW.assignees) EXCEPT SELECT unnest(OLD.assignees));
            removed := ARRAY(SELECT unnest(OLD.assignees) EXCEPT SELECT unnest(NEW.assignees));

            FOREACH assignee IN ARRAY added
            LOOP
                DECLARE
                    user_name TEXT;
                BEGIN
                    SELECT display_name INTO user_name FROM users WHERE id = assignee;
                    PERFORM log_activity(
                        NEW.tenant_id,
                        'task',
                        NEW.id,
                        'assignee_added',
                        v_actor_id,
                        jsonb_build_object('user', jsonb_build_object('id', assignee, 'name', user_name))
                    );
                END;
            END LOOP;

            FOREACH assignee IN ARRAY removed
            LOOP
                DECLARE
                    user_name TEXT;
                BEGIN
                    SELECT display_name INTO user_name FROM users WHERE id = assignee;
                    PERFORM log_activity(
                        NEW.tenant_id,
                        'task',
                        NEW.id,
                        'assignee_removed',
                        v_actor_id,
                        jsonb_build_object('user', jsonb_build_object('id', assignee, 'name', user_name))
                    );
                END;
            END LOOP;
        END;
    END IF;

    IF OLD.project_id IS DISTINCT FROM NEW.project_id THEN
        DECLARE
            old_project_name TEXT;
            new_project_name TEXT;
        BEGIN
            SELECT name INTO old_project_name FROM projects WHERE id = OLD.project_id;
            SELECT name INTO new_project_name FROM projects WHERE id = NEW.project_id;

            PERFORM log_activity(
                NEW.tenant_id,
                'task',
                NEW.id,
                'project_changed',
                v_actor_id,
                jsonb_build_object(
                    'field', 'project',
                    'oldValue', jsonb_build_object('id', OLD.project_id, 'name', old_project_name),
                    'newValue', jsonb_build_object('id', NEW.project_id, 'name', new_project_name)
                )
            );
        END;
    END IF;

    IF OLD.parent_task_id IS DISTINCT FROM NEW.parent_task_id THEN
        DECLARE
            old_parent_name TEXT;
            new_parent_name TEXT;
        BEGIN
            SELECT name INTO old_parent_name FROM tasks WHERE id = OLD.parent_task_id;
            SELECT name INTO new_parent_name FROM tasks WHERE id = NEW.parent_task_id;

            PERFORM log_activity(
                NEW.tenant_id,
                'task',
                NEW.id,
                'parent_changed',
                v_actor_id,
                jsonb_build_object(
                    'field', 'parentTask',
                    'oldValue', jsonb_build_object('id', OLD.parent_task_id, 'name', old_parent_name),
                    'newValue', jsonb_build_object('id', NEW.parent_task_id, 'name', new_parent_name)
                )
            );
        END;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- Task Deleted Trigger
-- ============================================================
CREATE OR REPLACE FUNCTION task_deleted_trigger()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM log_activity(NEW.tenant_id, 'task', NEW.id, 'deleted', COALESCE(NEW.updated_by, NEW.created_by),
        jsonb_build_object('task', jsonb_build_object('id', NEW.id, 'name', NEW.name, 'taskIdentifier', NEW.task_identifier)));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
