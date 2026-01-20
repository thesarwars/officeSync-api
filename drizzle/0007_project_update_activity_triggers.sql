-- Migration: Project Update Activity Logging Triggers
-- Purpose: Automatically log update_changed and update_removed activities for project updates

-- ============================================================
-- Project Update Change Trigger
-- ============================================================

-- Project Update Changed (when an update is modified)
CREATE OR REPLACE FUNCTION project_update_changed_trigger()
RETURNS TRIGGER AS $$
DECLARE
    old_update_type_data RECORD;
    new_update_type_data RECORD;
    project_tenant_id UUID;
    update_type_changed BOOLEAN := false;
    body_changed BOOLEAN := false;
BEGIN
    -- Skip if only updated_at changed
    IF OLD.update_type_id = NEW.update_type_id AND OLD.body = NEW.body THEN
        RETURN NEW;
    END IF;
    
    -- Get project tenant_id
    SELECT tenant_id INTO project_tenant_id
    FROM projects
    WHERE id = NEW.project_id;
    
    -- Determine what changed
    update_type_changed := OLD.update_type_id IS DISTINCT FROM NEW.update_type_id;
    body_changed := OLD.body IS DISTINCT FROM NEW.body;
    
    -- Get old and new update type metadata
    SELECT id, name, icon, color INTO old_update_type_data
    FROM project_update_types
    WHERE id = OLD.update_type_id;
    
    SELECT id, name, icon, color INTO new_update_type_data
    FROM project_update_types
    WHERE id = NEW.update_type_id;
    
    -- Log activity with both detailed changes and summary
    PERFORM log_activity(
        project_tenant_id,
        'project',
        NEW.project_id,
        'update_changed',
        NEW.author_id,
        jsonb_build_object(
            'updateId', NEW.id,
            'preview', LEFT(NEW.body, 100),
            'changes', jsonb_build_object(
                'updateType', update_type_changed,
                'body', body_changed
            ),
            'oldValue', jsonb_build_object(
                'updateType', jsonb_build_object(
                    'id', old_update_type_data.id,
                    'name', old_update_type_data.name,
                    'icon', old_update_type_data.icon,
                    'color', old_update_type_data.color
                ),
                'preview', LEFT(OLD.body, 100)
            ),
            'newValue', jsonb_build_object(
                'updateType', jsonb_build_object(
                    'id', new_update_type_data.id,
                    'name', new_update_type_data.name,
                    'icon', new_update_type_data.icon,
                    'color', new_update_type_data.color
                ),
                'preview', LEFT(NEW.body, 100)
            )
        )
    );
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER project_update_after_update
    AFTER UPDATE ON project_updates
    FOR EACH ROW
    WHEN (OLD.update_type_id IS DISTINCT FROM NEW.update_type_id OR OLD.body IS DISTINCT FROM NEW.body)
    EXECUTE FUNCTION project_update_changed_trigger();

-- ============================================================
-- Project Update Deletion Trigger
-- ============================================================

-- Project Update Removed (when an update is soft deleted)
CREATE OR REPLACE FUNCTION project_update_removed_trigger()
RETURNS TRIGGER AS $$
DECLARE
    update_type_data RECORD;
    project_tenant_id UUID;
BEGIN
    -- Only log if being soft deleted
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
        -- Get full update type metadata
        SELECT id, name, icon, color INTO update_type_data
        FROM project_update_types
        WHERE id = NEW.update_type_id;
        
        -- Get project tenant_id
        SELECT tenant_id INTO project_tenant_id
        FROM projects
        WHERE id = NEW.project_id;
        
        -- Log activity
        PERFORM log_activity(
            project_tenant_id,
            'project',
            NEW.project_id,
            'update_removed',
            NEW.author_id,
            jsonb_build_object(
                'updateId', NEW.id,
                'updateType', jsonb_build_object(
                    'id', update_type_data.id,
                    'name', update_type_data.name,
                    'icon', update_type_data.icon,
                    'color', update_type_data.color
                ),
                'preview', LEFT(NEW.body, 100)
            )
        );
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER project_update_delete_trigger
    AFTER UPDATE ON project_updates
    FOR EACH ROW
    WHEN (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL)
    EXECUTE FUNCTION project_update_removed_trigger();
