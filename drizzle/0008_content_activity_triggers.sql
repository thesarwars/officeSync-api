-- Migration: Content Activity Logging Triggers
-- Purpose: Automatically log changed and removed activities for comments, notes, and files

-- ============================================================
-- Comment Triggers
-- ============================================================

-- Comment Changed (when a comment is modified)
CREATE OR REPLACE FUNCTION comment_changed_trigger()
RETURNS TRIGGER AS $$
DECLARE
    entity_tenant_id UUID;
BEGIN
    -- Skip if only updated_at changed
    IF OLD.body = NEW.body AND OLD.mentions = NEW.mentions THEN
        RETURN NEW;
    END IF;
    
    -- Get tenant_id from parent entity
    SELECT tenant_id INTO entity_tenant_id
    FROM projects WHERE id = NEW.entity_id AND NEW.entity_type = 'project'
    UNION
    SELECT tenant_id FROM tasks WHERE id = NEW.entity_id AND NEW.entity_type = 'task'
    LIMIT 1;
    
    -- Log activity
    PERFORM log_activity(
        entity_tenant_id,
        NEW.entity_type,
        NEW.entity_id,
        'comment_changed',
        NEW.author_id,
        jsonb_build_object(
            'commentId', NEW.id,
            'changes', jsonb_build_object(
                'body', OLD.body IS DISTINCT FROM NEW.body,
                'mentions', OLD.mentions IS DISTINCT FROM NEW.mentions
            ),
            'oldValue', jsonb_build_object(
                'preview', LEFT(OLD.body, 100),
                'mentions', OLD.mentions
            ),
            'newValue', jsonb_build_object(
                'preview', LEFT(NEW.body, 100),
                'mentions', NEW.mentions
            )
        )
    );
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER comment_after_update
    AFTER UPDATE ON comments
    FOR EACH ROW
    WHEN (OLD.body IS DISTINCT FROM NEW.body OR OLD.mentions IS DISTINCT FROM NEW.mentions)
    EXECUTE FUNCTION comment_changed_trigger();

-- Comment Removed (when a comment is soft deleted)
CREATE OR REPLACE FUNCTION comment_removed_trigger()
RETURNS TRIGGER AS $$
DECLARE
    entity_tenant_id UUID;
BEGIN
    -- Only log if being soft deleted
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
        -- Get tenant_id from parent entity
        SELECT tenant_id INTO entity_tenant_id
        FROM projects WHERE id = NEW.entity_id AND NEW.entity_type = 'project'
        UNION
        SELECT tenant_id FROM tasks WHERE id = NEW.entity_id AND NEW.entity_type = 'task'
        LIMIT 1;
        
        -- Log activity
        PERFORM log_activity(
            entity_tenant_id,
            NEW.entity_type,
            NEW.entity_id,
            'comment_removed',
            NEW.author_id,
            jsonb_build_object(
                'commentId', NEW.id,
                'preview', LEFT(NEW.body, 100)
            )
        );
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER comment_delete_trigger
    AFTER UPDATE ON comments
    FOR EACH ROW
    WHEN (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL)
    EXECUTE FUNCTION comment_removed_trigger();

-- ============================================================
-- Note Triggers
-- ============================================================

-- Note Changed (when a note is modified)
CREATE OR REPLACE FUNCTION note_changed_trigger()
RETURNS TRIGGER AS $$
DECLARE
    entity_tenant_id UUID;
BEGIN
    -- Skip if only updated_at changed or entity_id is NULL
    IF NEW.entity_id IS NULL OR OLD.body = NEW.body THEN
        RETURN NEW;
    END IF;
    
    -- Get tenant_id from parent entity
    SELECT tenant_id INTO entity_tenant_id
    FROM projects WHERE id = NEW.entity_id AND NEW.entity_type = 'project'
    UNION
    SELECT tenant_id FROM tasks WHERE id = NEW.entity_id AND NEW.entity_type = 'task'
    LIMIT 1;
    
    -- Log activity
    PERFORM log_activity(
        entity_tenant_id,
        NEW.entity_type,
        NEW.entity_id,
        'note_changed',
        NEW.author_id,
        jsonb_build_object(
            'noteId', NEW.id,
            'oldValue', jsonb_build_object(
                'preview', LEFT(OLD.body, 100)
            ),
            'newValue', jsonb_build_object(
                'preview', LEFT(NEW.body, 100)
            )
        )
    );
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER note_after_update
    AFTER UPDATE ON notes
    FOR EACH ROW
    WHEN (OLD.body IS DISTINCT FROM NEW.body)
    EXECUTE FUNCTION note_changed_trigger();

-- Note Removed (when a note is soft deleted)
CREATE OR REPLACE FUNCTION note_removed_trigger()
RETURNS TRIGGER AS $$
DECLARE
    entity_tenant_id UUID;
BEGIN
    -- Only log if being soft deleted and entity_id is not NULL
    IF NEW.entity_id IS NOT NULL AND NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
        -- Get tenant_id from parent entity
        SELECT tenant_id INTO entity_tenant_id
        FROM projects WHERE id = NEW.entity_id AND NEW.entity_type = 'project'
        UNION
        SELECT tenant_id FROM tasks WHERE id = NEW.entity_id AND NEW.entity_type = 'task'
        LIMIT 1;
        
        -- Log activity
        PERFORM log_activity(
            entity_tenant_id,
            NEW.entity_type,
            NEW.entity_id,
            'note_removed',
            NEW.author_id,
            jsonb_build_object(
                'noteId', NEW.id,
                'preview', LEFT(NEW.body, 100)
            )
        );
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER note_delete_trigger
    AFTER UPDATE ON notes
    FOR EACH ROW
    WHEN (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL)
    EXECUTE FUNCTION note_removed_trigger();

-- ============================================================
-- File Triggers
-- ============================================================

-- File Removed (when a file is soft deleted)
CREATE OR REPLACE FUNCTION file_removed_trigger()
RETURNS TRIGGER AS $$
BEGIN
    -- Only log if being soft deleted
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
        -- Log for project files
        IF NEW.project_id IS NOT NULL THEN
            PERFORM log_activity(
                NEW.tenant_id,
                'project',
                NEW.project_id,
                'file_removed',
                NEW.uploader_id,
                jsonb_build_object(
                    'fileId', NEW.id,
                    'fileName', NEW.original_name,
                    'fileSize', NEW.size_bytes,
                    'mimeType', NEW.mime_type
                )
            );
        -- Log for task files
        ELSIF NEW.task_id IS NOT NULL THEN
            PERFORM log_activity(
                NEW.tenant_id,
                'task',
                NEW.task_id,
                'file_removed',
                NEW.uploader_id,
                jsonb_build_object(
                    'fileId', NEW.id,
                    'fileName', NEW.original_name,
                    'fileSize', NEW.size_bytes,
                    'mimeType', NEW.mime_type
                )
            );
        END IF;
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER file_delete_trigger
    AFTER UPDATE ON files
    FOR EACH ROW
    WHEN (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL)
    EXECUTE FUNCTION file_removed_trigger();
