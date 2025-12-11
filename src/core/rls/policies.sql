-- =====================================================
-- Row Level Security (RLS) Policies
-- Enforces tenant isolation at the database level
-- =====================================================

-- Enable RLS on all tenant-scoped tables
-- Note: Run this AFTER running migrations

-- Enable Row Level Security Extension (if needed)
-- CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- =====================================================
-- TENANTS
-- =====================================================
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON tenants
    USING (id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- USERS
-- =====================================================
ALTER TABLE users ENABLE ROW LEVEL SECURITY;

CREATE POLICY user_isolation_policy ON users
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- USER PREFERENCES
-- =====================================================
ALTER TABLE user_preferences ENABLE ROW LEVEL SECURITY;

CREATE POLICY user_preferences_isolation_policy ON user_preferences
    USING (
        user_id IN (
            SELECT id FROM users WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        )
    );

-- =====================================================
-- TENANT PREFERENCES
-- =====================================================
ALTER TABLE tenant_preferences ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_preferences_isolation_policy ON tenant_preferences
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- TEAMS
-- =====================================================
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;

CREATE POLICY team_isolation_policy ON teams
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- TEAM MEMBERS
-- =====================================================
ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;

CREATE POLICY team_members_isolation_policy ON team_members
    USING (
        team_id IN (
            SELECT id FROM teams WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        )
    );

-- =====================================================
-- INVITES
-- =====================================================
ALTER TABLE invites ENABLE ROW LEVEL SECURITY;

CREATE POLICY invite_isolation_policy ON invites
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- INTEGRATIONS
-- =====================================================
ALTER TABLE integrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY integration_isolation_policy ON integrations
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- TOKENS
-- =====================================================
ALTER TABLE tokens ENABLE ROW LEVEL SECURITY;

CREATE POLICY token_isolation_policy ON tokens
    USING (
        user_id IN (
            SELECT id FROM users WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        )
    );

-- =====================================================
-- MS SUBSCRIPTIONS
-- =====================================================
ALTER TABLE ms_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY ms_subscription_isolation_policy ON ms_subscriptions
    USING (
        user_id IN (
            SELECT id FROM users WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        )
    );

-- =====================================================
-- PROJECTS
-- =====================================================
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;

CREATE POLICY project_isolation_policy ON projects
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- PROJECT SEQUENCES
-- =====================================================
ALTER TABLE project_sequences ENABLE ROW LEVEL SECURITY;

CREATE POLICY project_sequence_isolation_policy ON project_sequences
    USING (
        project_id IN (
            SELECT id FROM projects WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        )
    );

-- =====================================================
-- PROJECT EMAILS
-- =====================================================
ALTER TABLE project_emails ENABLE ROW LEVEL SECURITY;

CREATE POLICY project_email_isolation_policy ON project_emails
    USING (
        project_id IN (
            SELECT id FROM projects WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        )
    );

-- =====================================================
-- TASKS
-- =====================================================
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;

CREATE POLICY task_isolation_policy ON tasks
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- TASK EMAILS
-- =====================================================
ALTER TABLE task_emails ENABLE ROW LEVEL SECURITY;

CREATE POLICY task_email_isolation_policy ON task_emails
    USING (
        task_id IN (
            SELECT id FROM tasks WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        )
    );

-- =====================================================
-- GANTT
-- =====================================================
ALTER TABLE gantt ENABLE ROW LEVEL SECURITY;

CREATE POLICY gantt_isolation_policy ON gantt
    USING (
        (entity_type = 'project' AND entity_id IN (
            SELECT id FROM projects WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        ))
        OR
        (entity_type = 'task' AND entity_id IN (
            SELECT id FROM tasks WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        ))
    );

-- =====================================================
-- COMMENTS
-- =====================================================
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;

CREATE POLICY comment_isolation_policy ON comments
    USING (
        (entity_type = 'project' AND entity_id IN (
            SELECT id FROM projects WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        ))
        OR
        (entity_type = 'task' AND entity_id IN (
            SELECT id FROM tasks WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        ))
    );

-- =====================================================
-- NOTES
-- =====================================================
ALTER TABLE notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY note_isolation_policy ON notes
    USING (
        entity_id IS NULL
        OR
        (entity_type = 'project' AND entity_id IN (
            SELECT id FROM projects WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        ))
        OR
        (entity_type = 'task' AND entity_id IN (
            SELECT id FROM tasks WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        ))
    );

-- =====================================================
-- FILES
-- =====================================================
ALTER TABLE files ENABLE ROW LEVEL SECURITY;

CREATE POLICY file_isolation_policy ON files
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- ACTIVITIES
-- =====================================================
ALTER TABLE activities ENABLE ROW LEVEL SECURITY;

CREATE POLICY activity_isolation_policy ON activities
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- CHATS
-- =====================================================
ALTER TABLE chats ENABLE ROW LEVEL SECURITY;

CREATE POLICY chat_isolation_policy ON chats
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- CHAT MESSAGES
-- =====================================================
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY chat_message_isolation_policy ON chat_messages
    USING (
        chat_id IN (
            SELECT id FROM chats WHERE tenant_id = current_setting('app.current_tenant_id', true)::uuid
        )
    );

-- =====================================================
-- NOTIFICATIONS
-- =====================================================
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY notification_isolation_policy ON notifications
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- REMINDERS
-- =====================================================
ALTER TABLE reminders ENABLE ROW LEVEL SECURITY;

CREATE POLICY reminder_isolation_policy ON reminders
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- PLANS (No RLS - global data)
-- =====================================================
-- Plans are system-wide and don't need tenant isolation

-- =====================================================
-- SUBSCRIPTIONS
-- =====================================================
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY subscription_isolation_policy ON subscriptions
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- INVOICES
-- =====================================================
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;

CREATE POLICY invoice_isolation_policy ON invoices
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- BILLING HISTORY
-- =====================================================
ALTER TABLE billing_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY billing_history_isolation_policy ON billing_history
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- AUDIT LOGS
-- =====================================================
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY audit_log_isolation_policy ON audit_logs
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

-- =====================================================
-- HELPER FUNCTION: Set tenant context
-- =====================================================
CREATE OR REPLACE FUNCTION set_tenant_context(tenant_uuid uuid)
RETURNS void AS $$
BEGIN
    PERFORM set_config('app.current_tenant_id', tenant_uuid::text, false);
END;
$$ LANGUAGE plpgsql;

-- =====================================================
-- USAGE NOTES
-- =====================================================
-- Before executing any queries, set the tenant context:
-- SELECT set_tenant_context('tenant-uuid-here');
--
-- In application code, this should be set automatically
-- by middleware/interceptor based on the authenticated user's tenant_id
