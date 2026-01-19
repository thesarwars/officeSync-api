-- Migration: Automatic Activity Logging with Database Triggers
-- Purpose: Automatically log all project and task activities using PostgreSQL triggers

-- ============================================================
-- Helper Function: Log Activity
-- ============================================================
CREATE OR REPLACE FUNCTION log_activity(
    p_tenant_id UUID,
    p_entity_type content_entity_type,
    p_entity_id UUID,
    p_action TEXT,
    p_actor_id UUID,
    p_payload JSONB DEFAULT NULL
)
RETURNS void AS $$
BEGIN
    INSERT INTO activities (
        tenant_id,
        entity_type,
        entity_id,
        action,
        actor_id,
        payload,
        created_at,
        updated_at
    ) VALUES (
        p_tenant_id,
        p_entity_type,
        p_entity_id,
        p_action,
        p_actor_id,
        p_payload,
        NOW(),
        NOW()
    );
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- Project Triggers
-- ============================================================

-- Project Created
CREATE OR REPLACE FUNCTION project_created_trigger()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM log_activity(
        NEW.tenant_id,
        'project',
        NEW.id,
        'created',
        NEW.created_by,
        jsonb_build_object(
            'project', jsonb_build_object(
                'id', NEW.id,
                'name', NEW.name,
                'identifier', NEW.identifier
            )
        )
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER project_after_insert
    AFTER INSERT ON projects
    FOR EACH ROW
    EXECUTE FUNCTION project_created_trigger();

-- Project Updated (with change detection)
CREATE OR REPLACE FUNCTION project_updated_trigger()
RETURNS TRIGGER AS $$
BEGIN
    -- Skip if only updated_at changed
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
                NEW.created_by,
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
            NEW.created_by,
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
            SELECT name INTO old_lead_name FROM users WHERE id = OLD.lead_id;
            SELECT name INTO new_lead_name FROM users WHERE id = NEW.lead_id;
            
            PERFORM log_activity(
                NEW.tenant_id,
                'project',
                NEW.id,
                'lead_changed',
                NEW.created_by,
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
                NEW.created_by,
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
        -- Detect added assignees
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
                    SELECT name INTO user_name FROM users WHERE id = assignee;
                    PERFORM log_activity(
                        NEW.tenant_id,
                        'project',
                        NEW.id,
                        'assignee_added',
                        NEW.created_by,
                        jsonb_build_object('user', jsonb_build_object('id', assignee, 'name', user_name))
                    );
                END;
            END LOOP;
            
            FOREACH assignee IN ARRAY removed_assignees
            LOOP
                DECLARE
                    user_name TEXT;
                BEGIN
                    SELECT name INTO user_name FROM users WHERE id = assignee;
                    PERFORM log_activity(
                        NEW.tenant_id,
                        'project',
                        NEW.id,
                        'assignee_removed',
                        NEW.created_by,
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
            NEW.created_by,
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
            NEW.created_by,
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
            NEW.created_by,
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

CREATE TRIGGER project_after_update
    AFTER UPDATE ON projects
    FOR EACH ROW
    EXECUTE FUNCTION project_updated_trigger();

-- Project Deleted
CREATE OR REPLACE FUNCTION project_deleted_trigger()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
        PERFORM log_activity(
            NEW.tenant_id,
            'project',
            NEW.id,
            'deleted',
            NEW.created_by,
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

CREATE TRIGGER project_delete_trigger
    AFTER UPDATE ON projects
    FOR EACH ROW
    WHEN (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL)
    EXECUTE FUNCTION project_deleted_trigger();

-- ============================================================
-- Task Triggers
-- ============================================================

-- Task Created
CREATE OR REPLACE FUNCTION task_created_trigger()
RETURNS TRIGGER AS $$
BEGIN
    -- Log task creation activity (for task timeline)
    PERFORM log_activity(
        NEW.tenant_id,
        'task',
        NEW.id,
        'created',
        NEW.created_by,
        jsonb_build_object(
            'task', jsonb_build_object(
                'id', NEW.id,
                'name', NEW.name,
                'taskIdentifier', NEW.task_identifier
            )
        )
    );
    
    -- If task belongs to a project, also log it on project timeline
    IF NEW.project_id IS NOT NULL THEN
        PERFORM log_activity(
            NEW.tenant_id,
            'project',
            NEW.project_id,
            'task_created',
            NEW.created_by,
            jsonb_build_object(
                'task', jsonb_build_object(
                    'id', NEW.id,
                    'name', NEW.name,
                    'taskIdentifier', NEW.task_identifier
                )
            )
        );
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER task_after_insert
    AFTER INSERT ON tasks
    FOR EACH ROW
    EXECUTE FUNCTION task_created_trigger();

-- Task Updated (similar pattern to projects)
CREATE OR REPLACE FUNCTION task_updated_trigger()
RETURNS TRIGGER AS $$
BEGIN
    -- Similar to project updates but for tasks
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
                NEW.created_by,
                jsonb_build_object(
                    'field', 'status',
                    'oldValue', jsonb_build_object('id', OLD.status_id, 'name', old_status_name),
                    'newValue', jsonb_build_object('id', NEW.status_id, 'name', new_status_name)
                )
            );
        END;
    END IF;

    IF OLD.priority IS DISTINCT FROM NEW.priority THEN
        PERFORM log_activity(NEW.tenant_id, 'task', NEW.id, 'priority_changed', NEW.created_by,
            jsonb_build_object('field', 'priority', 'oldValue', OLD.priority, 'newValue', NEW.priority));
    END IF;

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
                    SELECT name INTO user_name FROM users WHERE id = assignee;
                    PERFORM log_activity(
                        NEW.tenant_id,
                        'task',
                        NEW.id,
                        'assignee_added',
                        NEW.created_by,
                        jsonb_build_object('user', jsonb_build_object('id', assignee, 'name', user_name))
                    );
                END;
            END LOOP;
            
            FOREACH assignee IN ARRAY removed
            LOOP
                DECLARE
                    user_name TEXT;
                BEGIN
                    SELECT name INTO user_name FROM users WHERE id = assignee;
                    PERFORM log_activity(
                        NEW.tenant_id,
                        'task',
                        NEW.id,
                        'assignee_removed',
                        NEW.created_by,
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
                NEW.created_by,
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
                NEW.created_by,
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

CREATE TRIGGER task_after_update
    AFTER UPDATE ON tasks
    FOR EACH ROW
    EXECUTE FUNCTION task_updated_trigger();

-- Task Deleted
CREATE OR REPLACE FUNCTION task_deleted_trigger()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM log_activity(NEW.tenant_id, 'task', NEW.id, 'deleted', NEW.created_by,
        jsonb_build_object('task', jsonb_build_object('id', NEW.id, 'name', NEW.name, 'taskIdentifier', NEW.task_identifier)));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER task_delete_trigger
    AFTER UPDATE ON tasks
    FOR EACH ROW
    WHEN (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL)
    EXECUTE FUNCTION task_deleted_trigger();

-- ============================================================
-- Content Triggers (Comments, Notes, Files, Updates)
-- ============================================================

-- Comments
CREATE OR REPLACE FUNCTION comment_created_trigger()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM log_activity(
        (SELECT tenant_id FROM projects WHERE id = NEW.entity_id AND NEW.entity_type = 'project'
         UNION SELECT tenant_id FROM tasks WHERE id = NEW.entity_id AND NEW.entity_type = 'task' LIMIT 1),
        NEW.entity_type,
        NEW.entity_id,
        'comment_added',
        NEW.author_id,
        jsonb_build_object('commentId', NEW.id, 'preview', LEFT(NEW.body, 100))
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER comment_after_insert
    AFTER INSERT ON comments
    FOR EACH ROW
    EXECUTE FUNCTION comment_created_trigger();

-- Notes
CREATE OR REPLACE FUNCTION note_created_trigger()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.entity_id IS NOT NULL THEN
        PERFORM log_activity(
            (SELECT tenant_id FROM projects WHERE id = NEW.entity_id AND NEW.entity_type = 'project'
             UNION SELECT tenant_id FROM tasks WHERE id = NEW.entity_id AND NEW.entity_type = 'task' LIMIT 1),
            NEW.entity_type,
            NEW.entity_id,
            'note_added',
            NEW.author_id,
            jsonb_build_object('noteId', NEW.id, 'preview', LEFT(NEW.body, 100))
        );
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER note_after_insert
    AFTER INSERT ON notes
    FOR EACH ROW
    EXECUTE FUNCTION note_created_trigger();

-- Files
CREATE OR REPLACE FUNCTION file_created_trigger()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.project_id IS NOT NULL THEN
        PERFORM log_activity(NEW.tenant_id, 'project', NEW.project_id, 'file_uploaded', NEW.uploader_id,
            jsonb_build_object('fileId', NEW.id, 'fileName', NEW.original_name, 'fileSize', NEW.size_bytes, 'mimeType', NEW.mime_type));
    ELSIF NEW.task_id IS NOT NULL THEN
        PERFORM log_activity(NEW.tenant_id, 'task', NEW.task_id, 'file_uploaded', NEW.uploader_id,
            jsonb_build_object('fileId', NEW.id, 'fileName', NEW.original_name, 'fileSize', NEW.size_bytes, 'mimeType', NEW.mime_type));
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER file_after_insert
    AFTER INSERT ON files
    FOR EACH ROW
    EXECUTE FUNCTION file_created_trigger();

-- Project Updates
CREATE OR REPLACE FUNCTION project_update_created_trigger()
RETURNS TRIGGER AS $$
DECLARE
    update_type_data RECORD;
BEGIN
    -- Get full update type metadata
    SELECT id, name, icon, color INTO update_type_data
    FROM project_update_types
    WHERE id = NEW.update_type_id;
    
    PERFORM log_activity(
        (SELECT tenant_id FROM projects WHERE id = NEW.project_id),
        'project',
        NEW.project_id,
        'update_posted',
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
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER project_update_after_insert
    AFTER INSERT ON project_updates
    FOR EACH ROW
    EXECUTE FUNCTION project_update_created_trigger();

-- Email/Message Linking
CREATE OR REPLACE FUNCTION project_email_linked_trigger()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM log_activity(
        (SELECT tenant_id FROM projects WHERE id = NEW.project_id),
        'project',
        NEW.project_id,
        'email_linked',
        NEW.linked_by,
        jsonb_build_object('conversationId', NEW.conversation_id, 'subject', NEW.subject_snapshot)
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER project_email_after_insert
    AFTER INSERT ON project_emails
    FOR EACH ROW
    EXECUTE FUNCTION project_email_linked_trigger();

CREATE OR REPLACE FUNCTION task_email_linked_trigger()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM log_activity(
        (SELECT tenant_id FROM tasks WHERE id = NEW.task_id),
        'task',
        NEW.task_id,
        'message_linked',
        NEW.linked_by,
        jsonb_build_object('messageId', NEW.message_id, 'subject', NEW.subject_snapshot)
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER task_email_after_insert
    AFTER INSERT ON task_emails
    FOR EACH ROW
    EXECUTE FUNCTION task_email_linked_trigger();
