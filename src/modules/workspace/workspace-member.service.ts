import { Injectable, Inject, ConflictException, ForbiddenException } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Logger } from 'nestjs-pino';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { isUniqueViolation } from '../../common/utils/pg-error';
import { tenants } from '../tenant/schema/tenant.schema';
import { users, type User } from '../user/schema/user.schema';
import { workspaceMembers, type WorkspaceMember } from './schema/workspace-member.schema';
import type { WorkspaceMembershipDto, WorkspaceRole } from './dto/workspace-member.dto';

/** A user together with their membership row in one workspace. */
export interface WorkspaceUserRow {
  user: User;
  membership: WorkspaceMember;
}

/**
 * WorkspaceMemberService
 *
 * The single owner of every `workspace_members` read/write, and the authority
 * for a user's effective role within a workspace — replacing reads of the
 * legacy `users.role`. Membership writes accept an optional `tx` so callers can
 * compose them into a transaction (`tx ?? this.db`, KAD-07).
 */
@Injectable()
export class WorkspaceMemberService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /** Every workspace this user belongs to, with their role and status in each. */
  async listForUser(userId: string): Promise<WorkspaceMembershipDto[]> {
    return this.db
      .select({
        tenantId: workspaceMembers.tenantId,
        name: tenants.name,
        role: workspaceMembers.role,
        status: workspaceMembers.status,
      })
      .from(workspaceMembers)
      .innerJoin(tenants, eq(workspaceMembers.tenantId, tenants.id))
      .where(and(eq(workspaceMembers.userId, userId), isNull(workspaceMembers.deletedAt)));
  }

  /**
   * The member directory of one workspace: every user holding a membership in
   * one of `statuses`, paired with that membership. Membership — not the legacy
   * `users.tenant_id` — decides who belongs to a workspace, so a user invited
   * from another workspace shows up here even though their `users` row still
   * points at the workspace they originally signed up in (STORY-012).
   *
   * Accounts deleted outright (`users.deleted_at`) are excluded everywhere.
   */
  async listWorkspaceUsers(tenantId: string, statuses: WorkspaceMember['status'][]): Promise<WorkspaceUserRow[]> {
    return this.db
      .select({ user: users, membership: workspaceMembers })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          eq(workspaceMembers.tenantId, tenantId),
          inArray(workspaceMembers.status, statuses),
          isNull(users.deletedAt),
        ),
      );
  }

  /**
   * One user as seen from inside a workspace, or null when they have never held
   * a membership there. Removed memberships are returned (the caller decides
   * whether that counts) so archive/restore can find them.
   */
  async getWorkspaceUser(userId: string, tenantId: string): Promise<WorkspaceUserRow | null> {
    const [row] = await this.db
      .select({ user: users, membership: workspaceMembers })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.tenantId, tenantId), isNull(users.deletedAt)))
      .limit(1);

    return row ?? null;
  }

  /** Change a member's role inside one workspace, leaving other workspaces alone. */
  async setRole(tenantId: string, userId: string, role: WorkspaceRole, tx?: DbTransaction): Promise<void> {
    const executor: DbExecutor = tx ?? this.db;
    try {
      await executor
        .update(workspaceMembers)
        .set({ role, updatedAt: new Date() })
        .where(and(eq(workspaceMembers.tenantId, tenantId), eq(workspaceMembers.userId, userId)));
    } catch (err) {
      // Promoting someone who already owns a workspace trips the one-owner
      // partial unique index; that is a caller error, not a server fault.
      if (isUniqueViolation(err, 'workspace_members_one_owner_per_user')) {
        throw new ConflictException('That user already owns a workspace');
      }
      throw err;
    }
    this.logger.log(`Set role ${role} for user ${userId} in tenant ${tenantId}`);
  }

  /**
   * Of the given users, those who are NOT active members of the workspace —
   * removed, never joined, or belonging to some other workspace entirely.
   *
   * Callers use this to refuse assignments. Membership, not `users.deleted_at`,
   * is what "archived" means now, so a check on the account's deletion flag
   * would never fire again.
   */
  async findNonActiveMembers(tenantId: string, userIds: string[]): Promise<string[]> {
    if (userIds.length === 0) return [];

    const active = await this.db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.tenantId, tenantId),
          inArray(workspaceMembers.userId, userIds),
          eq(workspaceMembers.status, 'active'),
          isNull(workspaceMembers.deletedAt),
        ),
      );

    const activeIds = new Set(active.map((row) => row.userId));
    return userIds.filter((id) => !activeIds.has(id));
  }

  /** Undo {@link removeMember}: the membership becomes active again, role intact. */
  async restoreMember(tenantId: string, userId: string, tx?: DbTransaction): Promise<void> {
    const executor: DbExecutor = tx ?? this.db;
    await executor
      .update(workspaceMembers)
      .set({ status: 'active', deletedAt: null, updatedAt: new Date() })
      .where(and(eq(workspaceMembers.tenantId, tenantId), eq(workspaceMembers.userId, userId)));
    this.logger.log(`Restored workspace membership for user ${userId} in tenant ${tenantId}`);
  }

  /** How many active workspaces this user owns — used to enforce the one-owned cap. */
  async countOwnerships(userId: string, tx?: DbExecutor): Promise<number> {
    const executor = tx ?? this.db;
    const [row] = await executor
      .select({ count: sql<number>`count(*)::int` })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.userId, userId),
          eq(workspaceMembers.role, 'owner'),
          eq(workspaceMembers.status, 'active'),
          isNull(workspaceMembers.deletedAt),
        ),
      );
    return row?.count ?? 0;
  }

  /** The membership row for a (user, workspace) pair, or null if there is none. */
  async getMembership(userId: string, tenantId: string): Promise<WorkspaceMember | null> {
    const [row] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.userId, userId),
          eq(workspaceMembers.tenantId, tenantId),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      .limit(1);

    return row ?? null;
  }

  /**
   * The user's effective role in a workspace, or null when they are not an
   * active member. This is the authorization source of truth.
   */
  async getRole(userId: string, tenantId: string): Promise<WorkspaceRole | null> {
    const membership = await this.getMembership(userId, tenantId);
    if (!membership || membership.status !== 'active') return null;
    return membership.role;
  }

  /**
   * The workspace a user should land in: their last-active one if still an
   * active member, else a workspace they own, else their first active
   * membership. Null when they have no active membership (e.g. onboarding not
   * yet complete).
   */
  async resolveActiveWorkspace(
    userId: string,
    preferredTenantId?: string | null,
  ): Promise<{ tenantId: string; role: WorkspaceRole } | null> {
    const active = (await this.listForUser(userId)).filter((m) => m.status === 'active');
    if (active.length === 0) return null;

    const pick =
      (preferredTenantId ? active.find((m) => m.tenantId === preferredTenantId) : undefined) ??
      active.find((m) => m.role === 'owner') ??
      active[0];

    return { tenantId: pick.tenantId, role: pick.role };
  }

  /** Throws unless the user is an active member of the workspace. */
  async assertActiveMember(userId: string, tenantId: string): Promise<WorkspaceMember> {
    const membership = await this.getMembership(userId, tenantId);
    if (!membership || membership.status !== 'active') {
      throw new ForbiddenException('You are not an active member of this workspace');
    }
    return membership;
  }

  /**
   * Add an active member to a workspace. Because `UNIQUE (tenant_id, user_id)`
   * forbids a second row, a prior (removed/invited) membership is reactivated
   * rather than duplicated; an already-active membership is a conflict.
   */
  async addMember(
    tenantId: string,
    userId: string,
    role: WorkspaceRole,
    invitedBy?: string | null,
    tx?: DbTransaction,
  ): Promise<WorkspaceMember> {
    const executor: DbExecutor = tx ?? this.db;

    const [existing] = await executor
      .select()
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.tenantId, tenantId), eq(workspaceMembers.userId, userId)))
      .limit(1);

    if (existing) {
      if (!existing.deletedAt && existing.status === 'active') {
        throw new ConflictException('User is already a member of this workspace');
      }
      const [reactivated] = await executor
        .update(workspaceMembers)
        .set({
          role,
          status: 'active',
          invitedBy: invitedBy ?? null,
          joinedAt: new Date(),
          deletedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(workspaceMembers.id, existing.id))
        .returning();
      this.logger.log(`Reactivated workspace membership for user ${userId} in tenant ${tenantId} as ${role}`);
      return reactivated;
    }

    const [member] = await executor
      .insert(workspaceMembers)
      .values({ tenantId, userId, role, status: 'active', invitedBy: invitedBy ?? null, joinedAt: new Date() })
      .returning();
    this.logger.log(`Added workspace membership for user ${userId} in tenant ${tenantId} as ${role}`);
    return member;
  }

  /** Soft-remove a member: mark `removed` and set `deleted_at`. */
  async removeMember(tenantId: string, userId: string, tx?: DbTransaction): Promise<void> {
    const executor: DbExecutor = tx ?? this.db;
    await executor
      .update(workspaceMembers)
      .set({ status: 'removed', deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(workspaceMembers.tenantId, tenantId),
          eq(workspaceMembers.userId, userId),
          isNull(workspaceMembers.deletedAt),
        ),
      );
  }
}
