import { Injectable, Inject } from '@nestjs/common';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { Logger } from 'nestjs-pino';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { users } from '../user/schema/user.schema';
import { projects } from '../project/schema/project.schema';
import { guestProjectAccess, type GuestProjectAccess } from './schema/guest.schema';

/** One guest in a workspace, flattened for the admin directory. */
export interface GuestDirectoryRow {
  userId: string;
  email: string;
  displayName: string;
  projectId: string;
  projectName: string;
  grantedAt: Date;
}

/**
 * GuestAccessService
 *
 * The single owner of every `guest_project_access` read/write, and the authority
 * for which projects a guest may see within a workspace. The scope guard
 * (STORY-015) and the guest invite provisioning (STORY-016) both go through it.
 * Writes accept an optional `tx` (KAD-07: `tx ?? this.db`).
 */
@Injectable()
export class GuestAccessService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Grant a guest access to a project. A prior (possibly revoked) grant for the
   * same (user, project) is reactivated rather than duplicated, since the unique
   * index forbids a second row.
   */
  async grant(
    tenantId: string,
    userId: string,
    projectId: string,
    grantedBy: string,
    tx?: DbTransaction,
  ): Promise<GuestProjectAccess> {
    const executor: DbExecutor = tx ?? this.db;

    const [existing] = await executor
      .select()
      .from(guestProjectAccess)
      .where(and(eq(guestProjectAccess.userId, userId), eq(guestProjectAccess.projectId, projectId)))
      .limit(1);

    if (existing) {
      const [reactivated] = await executor
        .update(guestProjectAccess)
        .set({ tenantId, grantedBy, deletedAt: null, updatedAt: new Date() })
        .where(eq(guestProjectAccess.id, existing.id))
        .returning();
      this.logger.log(`Reactivated guest access for user ${userId} to project ${projectId}`);
      return reactivated;
    }

    const [row] = await executor
      .insert(guestProjectAccess)
      .values({ tenantId, userId, projectId, grantedBy })
      .returning();
    this.logger.log(`Granted guest access for user ${userId} to project ${projectId}`);
    return row;
  }

  /** Revoke a guest's access to a project (soft delete). Idempotent. */
  async revoke(tenantId: string, userId: string, projectId: string, tx?: DbTransaction): Promise<void> {
    const executor: DbExecutor = tx ?? this.db;
    await executor
      .update(guestProjectAccess)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(guestProjectAccess.tenantId, tenantId),
          eq(guestProjectAccess.userId, userId),
          eq(guestProjectAccess.projectId, projectId),
          isNull(guestProjectAccess.deletedAt),
        ),
      );
    this.logger.log(`Revoked guest access for user ${userId} to project ${projectId}`);
  }

  /** The set of project ids a guest currently has active access to in a workspace. */
  async listProjectIds(userId: string, tenantId: string): Promise<string[]> {
    const rows = await this.db
      .select({ projectId: guestProjectAccess.projectId })
      .from(guestProjectAccess)
      .where(
        and(
          eq(guestProjectAccess.userId, userId),
          eq(guestProjectAccess.tenantId, tenantId),
          isNull(guestProjectAccess.deletedAt),
        ),
      );
    return rows.map((r) => r.projectId);
  }

  /** Whether a guest may access a specific project in a workspace. */
  async canAccessProject(userId: string, tenantId: string, projectId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: guestProjectAccess.id })
      .from(guestProjectAccess)
      .where(
        and(
          eq(guestProjectAccess.userId, userId),
          eq(guestProjectAccess.tenantId, tenantId),
          eq(guestProjectAccess.projectId, projectId),
          isNull(guestProjectAccess.deletedAt),
        ),
      )
      .limit(1);
    return !!row;
  }

  /**
   * The guest directory for a workspace: every active grant with its guest and
   * project, optionally narrowed to one project. The admin Guests pages read this.
   */
  async listGuestsForTenant(tenantId: string, projectId?: string): Promise<GuestDirectoryRow[]> {
    const conditions = [eq(guestProjectAccess.tenantId, tenantId), isNull(guestProjectAccess.deletedAt)];
    if (projectId) conditions.push(eq(guestProjectAccess.projectId, projectId));

    return this.db
      .select({
        userId: guestProjectAccess.userId,
        email: users.email,
        displayName: users.displayName,
        projectId: guestProjectAccess.projectId,
        projectName: projects.name,
        grantedAt: guestProjectAccess.createdAt,
      })
      .from(guestProjectAccess)
      .innerJoin(users, eq(users.id, guestProjectAccess.userId))
      .innerJoin(projects, eq(projects.id, guestProjectAccess.projectId))
      .where(and(...conditions));
  }

  /** Which of the given project ids the guest may access — used to filter list reads. */
  async filterAccessibleProjectIds(userId: string, tenantId: string, projectIds: string[]): Promise<string[]> {
    if (projectIds.length === 0) return [];
    const rows = await this.db
      .select({ projectId: guestProjectAccess.projectId })
      .from(guestProjectAccess)
      .where(
        and(
          eq(guestProjectAccess.userId, userId),
          eq(guestProjectAccess.tenantId, tenantId),
          inArray(guestProjectAccess.projectId, projectIds),
          isNull(guestProjectAccess.deletedAt),
        ),
      );
    return rows.map((r) => r.projectId);
  }
}
