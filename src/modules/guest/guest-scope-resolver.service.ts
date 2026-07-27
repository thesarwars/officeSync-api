import { Injectable, Inject } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { tasks } from '../task/schema/task.schema';
import { files } from '../content/schema/content.schema';

/**
 * GuestScopeResolver (EPIC-02, STORY-015)
 *
 * Resolves the *owning project* of an indirectly-scoped resource so the guest
 * scope guard can check it against `guest_project_access`. Reads the owning ids
 * directly (tenant-scoped) rather than routing through the feature services, to
 * keep the guard free of heavy cross-module dependencies. Read-only.
 */
@Injectable()
export class GuestScopeResolver {
  constructor(@Inject(DRIZZLE_CLIENT) private readonly db: Database) {}

  /** The project a task belongs to within a workspace, or null if none / cross-tenant. */
  async projectIdForTask(taskId: string, tenantId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ projectId: tasks.projectId })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId)))
      .limit(1);
    return row?.projectId ?? null;
  }

  /**
   * The project a file belongs to within a workspace: its direct `project_id`,
   * else the project of the task it is attached to. Null if neither resolves
   * (e.g. a chat/workspace-level file a guest must not reach).
   */
  async projectIdForFile(fileId: string, tenantId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ projectId: files.projectId, taskId: files.taskId })
      .from(files)
      .where(and(eq(files.id, fileId), eq(files.tenantId, tenantId)))
      .limit(1);

    if (!row) return null;
    if (row.projectId) return row.projectId;
    if (row.taskId) return this.projectIdForTask(row.taskId, tenantId);
    return null;
  }
}
