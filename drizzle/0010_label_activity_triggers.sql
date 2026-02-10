-- Migration: Label Toggle Activity Logging Triggers
-- Purpose: Automatically log label_added and label_removed activities for projects and tasks

-- ============================================================
-- Project Label Toggle Triggers
-- ============================================================

-- Project Label Added (when a new toggle is created with isActive=true)
CREATE OR REPLACE FUNCTION project_label_added_trigger()
RETURNS TRIGGER AS $$
DECLARE
    label_data RECORD;
    project_tenant_id UUID;
BEGIN
    -- Only log if label is being activated
    IF NEW.is_active = true THEN
        -- Get label details
        SELECT id, name, icon, color INTO label_data
        FROM project_labels
        WHERE id = NEW.label_id;
        
        -- Get project tenant_id
        SELECT tenant_id INTO project_tenant_id
        FROM projects
        WHERE id = NEW.project_id;
        
        -- Log activity
        PERFORM log_activity(
            project_tenant_id,
            'project',
            NEW.project_id,
            'label_added',
            NEW.activated_by,
            jsonb_build_object(
                'label', jsonb_build_object(
                    'id', label_data.id,
                    'name', label_data.name,
                    'icon', label_data.icon,
                    'color', label_data.color
                ),
                'eventId', NEW.id
            )
        );
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER project_label_toggle_after_insert
    AFTER INSERT ON project_label_toggles
    FOR EACH ROW
    EXECUTE FUNCTION project_label_added_trigger();

-- Project Label Removed (when a toggle is updated to isActive=false)
CREATE OR REPLACE FUNCTION project_label_removed_trigger()
RETURNS TRIGGER AS $$
DECLARE
    label_data RECORD;
    project_tenant_id UUID;
BEGIN
    -- Only log if label is being deactivated (was active, now inactive)
    IF OLD.is_active = true AND NEW.is_active = false THEN
        -- Get label details
        SELECT id, name, icon, color INTO label_data
        FROM project_labels
        WHERE id = NEW.label_id;
        
        -- Get project tenant_id
        SELECT tenant_id INTO project_tenant_id
        FROM projects
        WHERE id = NEW.project_id;
        
        -- Log activity (use deactivated_by if available, otherwise use activated_by)
        PERFORM log_activity(
            project_tenant_id,
            'project',
            NEW.project_id,
            'label_removed',
            COALESCE(NEW.deactivated_by, NEW.activated_by),
            jsonb_build_object(
                'label', jsonb_build_object(
                    'id', label_data.id,
                    'name', label_data.name,
                    'icon', label_data.icon,
                    'color', label_data.color
                ),
                'eventId', NEW.id
            )
        );
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER project_label_toggle_after_update
    AFTER UPDATE ON project_label_toggles
    FOR EACH ROW
    EXECUTE FUNCTION project_label_removed_trigger();

-- ============================================================
-- Task Label Toggle Triggers
-- ============================================================

-- Task Label Added (when a new toggle is created with isActive=true)
CREATE OR REPLACE FUNCTION task_label_added_trigger()
RETURNS TRIGGER AS $$
DECLARE
    label_data RECORD;
    task_tenant_id UUID;
BEGIN
    -- Only log if label is being activated
    IF NEW.is_active = true THEN
        -- Get label details
        SELECT id, name, icon, color INTO label_data
        FROM task_labels
        WHERE id = NEW.label_id;
        
        -- Get task tenant_id
        SELECT tenant_id INTO task_tenant_id
        FROM tasks
        WHERE id = NEW.task_id;
        
        -- Log activity
        PERFORM log_activity(
            task_tenant_id,
            'task',
            NEW.task_id,
            'label_added',
            NEW.activated_by,
            jsonb_build_object(
                'label', jsonb_build_object(
                    'id', label_data.id,
                    'name', label_data.name,
                    'icon', label_data.icon,
                    'color', label_data.color
                ),
                'eventId', NEW.id
            )
        );
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER task_label_toggle_after_insert
    AFTER INSERT ON task_label_toggles
    FOR EACH ROW
    EXECUTE FUNCTION task_label_added_trigger();

-- Task Label Removed (when a toggle is updated to isActive=false)
CREATE OR REPLACE FUNCTION task_label_removed_trigger()
RETURNS TRIGGER AS $$
DECLARE
    label_data RECORD;
    task_tenant_id UUID;
BEGIN
    -- Only log if label is being deactivated (was active, now inactive)
    IF OLD.is_active = true AND NEW.is_active = false THEN
        -- Get label details
        SELECT id, name, icon, color INTO label_data
        FROM task_labels
        WHERE id = NEW.label_id;
        
        -- Get task tenant_id
        SELECT tenant_id INTO task_tenant_id
        FROM tasks
        WHERE id = NEW.task_id;
        
        -- Log activity (use deactivated_by if available, otherwise use activated_by)
        PERFORM log_activity(
            task_tenant_id,
            'task',
            NEW.task_id,
            'label_removed',
            COALESCE(NEW.deactivated_by, NEW.activated_by),
            jsonb_build_object(
                'label', jsonb_build_object(
                    'id', label_data.id,
                    'name', label_data.name,
                    'icon', label_data.icon,
                    'color', label_data.color
                ),
                'eventId', NEW.id
            )
        );
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER task_label_toggle_after_update
    AFTER UPDATE ON task_label_toggles
    FOR EACH ROW
    EXECUTE FUNCTION task_label_removed_trigger();
