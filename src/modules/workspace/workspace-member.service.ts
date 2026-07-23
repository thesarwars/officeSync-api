import { Injectable, Inject, ConflictException, ForbiddenException } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { Logger } from 'nestjs-pino';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { tenants } from '../tenant/schema/tenant.schema';
import { workspaceMembers, type WorkspaceMember } from './schema/workspace-member.schema';
import type { WorkspaceMembershipDto, WorkspaceRole } from './dto/workspace-member.dto';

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
