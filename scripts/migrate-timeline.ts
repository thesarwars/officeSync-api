import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { createDrizzleClient } from '../src/config/database.config';
import 'dotenv/config';

async function migrateTimeline() {
  // Create ConfigService with current environment
  const configService = new ConfigService();

  // Use existing Drizzle client setup
  const db = createDrizzleClient(configService);

  try {
    console.log('Creating timeline_event_type enum...');
    await db.execute(sql`
      DO $$ BEGIN
        CREATE TYPE timeline_event_type AS ENUM(
          'project.update',
          'project.comment',
          'project.note',
          'project.file',
          'project.task.created'
        );
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;
    `);
    console.log('Enum created or already exists');

    console.log('Creating project_timelines table...');
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS project_timelines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL,
        project_id uuid NOT NULL,
        event_type timeline_event_type NOT NULL,
        entity_type text NOT NULL,
        entity_id uuid NOT NULL,
        actor_id uuid NOT NULL,
        event_timestamp timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz
      );
    `);
    console.log('Table created or already exists');

    console.log('Adding foreign keys...');
    await db.execute(sql`
      DO $$ BEGIN
        ALTER TABLE project_timelines 
          ADD CONSTRAINT project_timelines_tenant_id_tenants_id_fk 
          FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;
    `);

    await db.execute(sql`
      DO $$ BEGIN
        ALTER TABLE project_timelines 
          ADD CONSTRAINT project_timelines_project_id_projects_id_fk 
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;
    `);

    await db.execute(sql`
      DO $$ BEGIN
        ALTER TABLE project_timelines 
          ADD CONSTRAINT project_timelines_actor_id_users_id_fk 
          FOREIGN KEY (actor_id) REFERENCES users(id);
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;
    `);
    console.log('Foreign keys added');

    console.log('Creating indexes...');
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_project_timelines_project_time 
        ON project_timelines(project_id, event_timestamp DESC, id DESC) 
        WHERE deleted_at IS NULL;
    `);

    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_project_timelines_tenant 
        ON project_timelines(tenant_id, event_timestamp DESC) 
        WHERE deleted_at IS NULL;
    `);

    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_project_timelines_entity 
        ON project_timelines(entity_type, entity_id) 
        WHERE deleted_at IS NULL;
    `);

    console.log('Indexes created');

    console.log('\nMigration completed successfully!');
  } catch (error) {
    console.error('Migration failed:', error);
    throw error;
  } finally {
    // Close the connection
    process.exit(0);
  }
}

migrateTimeline();
