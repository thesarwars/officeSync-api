import { Injectable, Inject } from '@nestjs/common';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { plans, subscriptions, type PlanLimits } from './schema/billing.schema';
import { projects } from '../project/schema/project.schema';
import { tasks } from '../task/schema/task.schema';
import { workspaceMembers } from '../workspace/schema/workspace-member.schema';
import { guestProjectAccess } from '../guest/schema/guest.schema';
import { files } from '../content/schema/content.schema';
import { FREE_LIMITS } from './plan-limits.constants';
import { EntitlementException, ENTITLEMENT_CODES } from './entitlements.exceptions';

/** Countable, per-workspace resources with a numeric cap. */
export type CountableResource = 'project' | 'task' | 'user';

/** The five per-plan feature flags. */
export type FeatureFlag = 'ganttEnabled' | 'advancedSearch' | 'followUpReminders' | 'emailSignature' | 'guestsEnabled';

/** Usage vs limits snapshot for the billing UI (STORY-022). */
export interface UsageSnapshot {
  limits: PlanLimits;
  usage: { projects: number; tasks: number; users: number; guests: number; storageBytes: number };
}

/**
 * EntitlementsService (EPIC-03, STORY-019)
 *
 * The single authority for a workspace's effective limits and the one place that
 * enforces them. Resolution: `subscription.limits_override` merged over the
 * plan's `limits`, else the plan's `limits`, else Free. A workspace with no
 * subscription — or one on a plan without a `limits` jsonb (a tier drafted in the
 * back office before it was configured) — resolves to Free, and a missing `free`
 * plan row falls back to the
 * {@link FREE_LIMITS} constant, so enforcement never crashes and is never more
 * permissive than Free by accident.
 */
@Injectable()
export class EntitlementsService {
  constructor(@Inject(DRIZZLE_CLIENT) private readonly db: Database) {}

  /** The Free plan's limits from the DB, or the code constant if the row is absent. */
  private async freeLimits(): Promise<PlanLimits> {
    const [free] = await this.db.select().from(plans).where(eq(plans.code, 'free')).limit(1);
    return free?.limits ?? FREE_LIMITS;
  }

  /**
   * The effective limits for a workspace. Override wins field-by-field over the
   * plan (a partial override only replaces the fields it sets), plan wins over
   * Free.
   */
  async getLimits(tenantId: string): Promise<PlanLimits> {
    const [sub] = await this.db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.tenantId, tenantId), isNull(subscriptions.deletedAt)))
      .limit(1);

    const free = await this.freeLimits();
    if (!sub) return free;

    const [plan] = await this.db.select().from(plans).where(eq(plans.id, sub.planId)).limit(1);
    const base = plan?.limits ?? free;

    return sub.limitsOverride ? { ...base, ...sub.limitsOverride } : base;
  }

  private async count(table: typeof projects | typeof tasks, tenantId: string): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(table)
      .where(and(eq(table.tenantId, tenantId), isNull(table.deletedAt)));
    return row?.count ?? 0;
  }

  /** Active non-guest seats in the workspace. */
  private async countUsers(tenantId: string): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.tenantId, tenantId),
          eq(workspaceMembers.status, 'active'),
          ne(workspaceMembers.role, 'guest'),
          isNull(workspaceMembers.deletedAt),
        ),
      );
    return row?.count ?? 0;
  }

  /** Active guest members in the workspace (across all projects). */
  private async countGuests(tenantId: string): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(distinct ${workspaceMembers.userId})::int` })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.tenantId, tenantId),
          eq(workspaceMembers.status, 'active'),
          eq(workspaceMembers.role, 'guest'),
          isNull(workspaceMembers.deletedAt),
        ),
      );
    return row?.count ?? 0;
  }

  private async usageFor(resource: CountableResource, tenantId: string): Promise<number> {
    if (resource === 'project') return this.count(projects, tenantId);
    if (resource === 'task') return this.count(tasks, tenantId);
    return this.countUsers(tenantId);
  }

  private limitFor(resource: CountableResource, limits: PlanLimits): number | null {
    if (resource === 'project') return limits.maxProjects;
    if (resource === 'task') return limits.maxTasks;
    return limits.maxUsers;
  }

  private messageFor(resource: CountableResource): string {
    const nouns = { project: 'Project', task: 'Task', user: 'Member' };
    return `${nouns[resource]} limit reached on your current plan — upgrade to add more.`;
  }

  /**
   * Block creating another `resource` when the workspace is at/over its cap.
   * `null` limit = unlimited. Because usage is a live count, this also yields the
   * over-limit "retain readable, block new" behaviour after a downgrade
   * (STORY-021) with no extra logic.
   */
  async assertCanCreate(tenantId: string, resource: CountableResource): Promise<void> {
    const limits = await this.getLimits(tenantId);
    const limit = this.limitFor(resource, limits);
    if (limit === null) return;

    const usage = await this.usageFor(resource, tenantId);
    if (usage >= limit) {
      throw new EntitlementException(ENTITLEMENT_CODES[resource], this.messageFor(resource));
    }
  }

  /** Whether the workspace's plan enables a feature. */
  async isFeatureEnabled(tenantId: string, flag: FeatureFlag): Promise<boolean> {
    const limits = await this.getLimits(tenantId);
    return limits[flag] === true;
  }

  /** Throw a FEATURE_DISABLED error unless the feature is enabled. */
  async assertFeature(tenantId: string, flag: FeatureFlag): Promise<void> {
    if (!(await this.isFeatureEnabled(tenantId, flag))) {
      throw new EntitlementException(
        ENTITLEMENT_CODES.feature,
        'This feature is not available on your current plan — upgrade to enable it.',
      );
    }
  }

  /**
   * Guest cap: guests must be enabled AND the project must be under
   * `maxGuestsPerProject`. Backs the EPIC-02 GuestEntitlementPort seam.
   */
  async assertCanInviteGuest(tenantId: string, projectId: string): Promise<void> {
    const limits = await this.getLimits(tenantId);
    if (!limits.guestsEnabled) {
      throw new EntitlementException(
        ENTITLEMENT_CODES.guest,
        'Guests are not available on your current plan — upgrade to invite guests.',
      );
    }
    // Workspace-wide guest cap (e.g. Pro = 10 total). Distinct active guests.
    if (limits.maxGuestsTotal !== null) {
      const total = await this.countGuests(tenantId);
      if (total >= limits.maxGuestsTotal) {
        throw new EntitlementException(
          ENTITLEMENT_CODES.guest,
          `Your plan's total guest limit (${limits.maxGuestsTotal}) has been reached — upgrade to invite more.`,
        );
      }
    }
    if (limits.maxGuestsPerProject !== null) {
      const [row] = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(guestProjectAccess)
        .where(
          and(
            eq(guestProjectAccess.tenantId, tenantId),
            eq(guestProjectAccess.projectId, projectId),
            isNull(guestProjectAccess.deletedAt),
          ),
        );
      if ((row?.count ?? 0) >= limits.maxGuestsPerProject) {
        throw new EntitlementException(
          ENTITLEMENT_CODES.guest,
          'This project has reached its guest limit — upgrade for more.',
        );
      }
    }
  }

  /** Current storage use (bytes) for the workspace. */
  private async storageUsed(tenantId: string): Promise<number> {
    const [row] = await this.db
      .select({ total: sql<number>`coalesce(sum(${files.sizeBytes}), 0)::bigint` })
      .from(files)
      .where(and(eq(files.tenantId, tenantId), isNull(files.deletedAt)));
    return Number(row?.total ?? 0);
  }

  /** Block an upload that would push the workspace over its storage quota. */
  async assertStorageAvailable(tenantId: string, addBytes: number): Promise<void> {
    const limits = await this.getLimits(tenantId);
    if (limits.storageBytes === null) return;

    const used = await this.storageUsed(tenantId);
    if (used + addBytes > limits.storageBytes) {
      throw new EntitlementException(
        ENTITLEMENT_CODES.storage,
        'Storage limit reached on your current plan — upgrade for more space.',
      );
    }
  }

  /**
   * The history cutoff for time-bound reads (STORY-020): `null` when the plan has
   * unlimited history, else the date before which content is hidden (not deleted).
   */
  async getHistoryCutoff(tenantId: string): Promise<Date | null> {
    const { historyDays } = await this.getLimits(tenantId);
    return historyDays === null ? null : new Date(Date.now() - historyDays * 86_400_000);
  }

  /** Usage vs limits for the billing UI (STORY-022). */
  async getUsage(tenantId: string): Promise<UsageSnapshot> {
    const [limits, projectsUsed, tasksUsed, usersUsed, guestsUsed, storageBytes] = await Promise.all([
      this.getLimits(tenantId),
      this.count(projects, tenantId),
      this.count(tasks, tenantId),
      this.countUsers(tenantId),
      this.countGuests(tenantId),
      this.storageUsed(tenantId),
    ]);
    return {
      limits,
      usage: { projects: projectsUsed, tasks: tasksUsed, users: usersUsed, guests: guestsUsed, storageBytes },
    };
  }
}
