import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { Logger } from 'nestjs-pino';

import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { isUniqueViolation } from '../../../common/utils/pg-error';
import { plans, subscriptions } from '../../billing/schema/billing.schema';
import type { Plan, PlanLimits } from '../../billing/schema/billing.schema';
import { BackOfficePlanDto, CreatePlanDto, PROTECTED_PLAN_CODES, UpdatePlanDto } from './dto/plan.dto';
import type { PlanLimitsDto } from './dto/plan.dto';

/** Explicit ladder, matching `GET /billing/plans` so both screens list plans the same way. */
const PLAN_ORDER_SQL = sql`case ${plans.code} when 'free' then 0 when 'pro' then 1 when 'business' then 2 when 'enterprise' then 3 else 4 end`;

/**
 * Live subscriptions per plan, as a LEFT JOIN + GROUP BY rather than a correlated subquery.
 *
 * The subquery form is the obvious way to write this and is silently wrong here: inside a
 * `sql` template drizzle emits **unqualified** column names, so
 * `where ${subscriptions.planId} = ${plans.id}` renders as `where "plan_id" = "id"`, both of
 * which resolve against the subquery's own FROM. That compares a subscription's plan_id to
 * its own id — two uuids, so Postgres accepts it — and every plan reports zero subscribers.
 * In a join, drizzle qualifies both sides, because more than one table is in scope.
 */
const SUBSCRIBER_JOIN = and(eq(subscriptions.planId, plans.id), isNull(subscriptions.deletedAt));
const SUBSCRIBER_COUNT = sql<number>`count(${subscriptions.id})::int`;

const isProtectedCode = (code: string): boolean => (PROTECTED_PLAN_CODES as readonly string[]).includes(code);

/**
 * The plan catalog as the back office manages it (list / create / edit / retire).
 *
 * This is the first **write** surface in the back office; everything before it was
 * read-only. Two things follow from that, and they shape the whole file:
 *
 * 1. `plans` is not tenant-scoped, and neither is this service. Editing one row here
 *    changes what every customer is offered and what every subscription on that plan is
 *    entitled to, because `EntitlementsService` resolves limits from `plans.limits` on
 *    each request. There is no per-tenant blast radius to fall back on.
 * 2. Stripe is a second source of truth this service cannot write to. `priceAmount` drives
 *    what the catalog *displays*; `stripePriceIdMonthly`/`Yearly` drive what a customer is
 *    actually *charged*. Editing the first does not change the second, so the response
 *    carries `stripeLinked` and the caller is expected to surface it — see
 *    `BackOfficePlanDto.stripeLinked`. The Stripe id columns are not writable here at all:
 *    they are environment-specific and owned by `scripts/setup-stripe-products.ts`.
 */
@Injectable()
export class BackOfficePlansService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * The full catalog, including inactive plans (which the customer-facing
   * `GET /billing/plans` filters out) and, on request, retired ones. Each row carries the
   * number of live subscriptions on it, so the operator can see what a price edit touches
   * before making it.
   */
  async list(includeDeleted = false): Promise<BackOfficePlanDto[]> {
    const rows = await this.db
      .select({ plan: plans, subscriberCount: SUBSCRIBER_COUNT })
      .from(plans)
      .leftJoin(subscriptions, SUBSCRIBER_JOIN)
      .where(includeDeleted ? undefined : isNull(plans.deletedAt))
      .groupBy(plans.id)
      .orderBy(PLAN_ORDER_SQL, plans.priceAmount);

    return rows.map((row) => this.toDto(row.plan, row.subscriberCount));
  }

  /** One plan by id, with the same derived fields as {@link list}. Null when absent. */
  async findById(id: string, includeDeleted = false): Promise<BackOfficePlanDto | null> {
    const [row] = await this.db
      .select({ plan: plans, subscriberCount: SUBSCRIBER_COUNT })
      .from(plans)
      .leftJoin(subscriptions, SUBSCRIBER_JOIN)
      .where(includeDeleted ? eq(plans.id, id) : and(eq(plans.id, id), isNull(plans.deletedAt)))
      .groupBy(plans.id)
      .limit(1);

    return row ? this.toDto(row.plan, row.subscriberCount) : null;
  }

  async create(dto: CreatePlanDto): Promise<BackOfficePlanDto> {
    const limits = dto.limits ? this.normalizeLimits(dto.limits) : null;

    try {
      const [created] = await this.db
        .insert(plans)
        .values({
          name: dto.name.trim(),
          code: dto.code,
          priceAmount: dto.priceAmount,
          priceAmountYearly: dto.priceAmountYearly ?? null,
          discountPercent: dto.discountPercent ?? null,
          currency: dto.currency ?? 'USD',
          interval: dto.interval ?? 'month',
          // Kept in step with `limits.maxUsers` rather than accepted separately. The column
          // is legacy — entitlements reads `limits` — and letting the two be set
          // independently is the only way they can ever disagree.
          maxUsers: limits?.maxUsers ?? null,
          limits,
          active: dto.active ?? true,
        })
        .returning();

      this.logger.log(`Back office created plan ${created.code} (${created.id})`);
      // A plan cannot have subscribers the instant it is created.
      return this.toDto(created, 0);
    } catch (err) {
      // `plans.code` is UNIQUE with no partial predicate, so a **soft-deleted** plan still
      // occupies its code. Saying so is the difference between an operator restoring the
      // retired row and an operator inventing `growth-2` to get around a phantom conflict.
      if (isUniqueViolation(err, 'plans_code_unique')) {
        throw new ConflictException(
          `A plan with code '${dto.code}' already exists (it may be retired — include deleted plans to find it)`,
        );
      }
      throw err;
    }
  }

  async update(id: string, dto: UpdatePlanDto): Promise<BackOfficePlanDto> {
    const existing = await this.requireLivePlan(id);

    // Deactivating a protected code is refused for the same reason deleting it is: the
    // product resolves these by name and has no fallback when the lookup comes back empty.
    // `free` in particular is what onboarding subscribes every new workspace to.
    if (dto.active === false && isProtectedCode(existing.code)) {
      throw new ConflictException(
        `Plan '${existing.code}' cannot be deactivated — the product resolves it by code (signup default, checkout, or entitlements fallback)`,
      );
    }

    const limits = dto.limits === undefined ? undefined : dto.limits === null ? null : this.normalizeLimits(dto.limits);

    const [updated] = await this.db
      .update(plans)
      .set({
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.priceAmount !== undefined ? { priceAmount: dto.priceAmount } : {}),
        ...(dto.priceAmountYearly !== undefined ? { priceAmountYearly: dto.priceAmountYearly } : {}),
        ...(dto.discountPercent !== undefined ? { discountPercent: dto.discountPercent } : {}),
        ...(dto.currency !== undefined ? { currency: dto.currency } : {}),
        ...(dto.interval !== undefined ? { interval: dto.interval } : {}),
        ...(limits !== undefined ? { limits, maxUsers: limits?.maxUsers ?? null } : {}),
        ...(dto.active !== undefined ? { active: dto.active } : {}),
        updatedAt: new Date(),
      })
      .where(eq(plans.id, id))
      .returning();

    this.logger.log(`Back office updated plan ${updated.code} (${updated.id})`);
    return (await this.findById(updated.id))!;
  }

  /**
   * Retire a plan: soft-delete and deactivate in one write.
   *
   * Soft, not hard. `subscriptions.plan_id` references `plans.id` with no ON DELETE action,
   * so a hard delete is impossible while anything points at the row and would destroy the
   * name behind historical billing records even when it is not. Refusing outright while
   * subscribers exist is the other half of that: silently moving customers to another plan
   * is not a decision a DELETE should make on an operator's behalf.
   */
  async remove(id: string): Promise<BackOfficePlanDto> {
    const existing = await this.requireLivePlan(id);

    if (isProtectedCode(existing.code)) {
      throw new ConflictException(
        `Plan '${existing.code}' cannot be retired — the product resolves it by code (signup default, checkout, or entitlements fallback)`,
      );
    }

    const [{ count }] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(subscriptions)
      .where(and(eq(subscriptions.planId, id), isNull(subscriptions.deletedAt)));

    if (count > 0) {
      throw new ConflictException(
        `Plan '${existing.code}' still has ${count} subscription(s). Move them to another plan before retiring it.`,
      );
    }

    const now = new Date();
    const [removed] = await this.db
      .update(plans)
      .set({ deletedAt: now, active: false, updatedAt: now })
      .where(eq(plans.id, id))
      .returning();

    this.logger.log(`Back office retired plan ${removed.code} (${removed.id})`);
    return this.toDto(removed, 0);
  }

  /** The plan row, or 404. A retired plan is treated as absent — it must be restored, not edited. */
  private async requireLivePlan(id: string): Promise<Plan> {
    const [row] = await this.db
      .select()
      .from(plans)
      .where(and(eq(plans.id, id), isNull(plans.deletedAt)))
      .limit(1);

    if (!row) {
      throw new NotFoundException('Plan not found');
    }
    return row;
  }

  /**
   * Fill every key of the entitlement set explicitly.
   *
   * The DTO marks the numerics `@IsOptional()` so `null` (= unlimited) is accepted, which
   * also lets a caller omit them entirely. Storing that object as-is would drop the missing
   * keys from the jsonb, and a *missing* key reads back as `undefined` — which
   * `EntitlementsService` would spread over the Free defaults rather than treat as
   * unlimited. Normalizing here means an omitted cap and an explicit null mean the same
   * thing, and the stored shape always matches `PlanLimits`.
   */
  private normalizeLimits(dto: PlanLimitsDto): PlanLimits {
    return {
      maxUsers: dto.maxUsers ?? null,
      maxProjects: dto.maxProjects ?? null,
      maxTasks: dto.maxTasks ?? null,
      maxGuestsTotal: dto.maxGuestsTotal ?? null,
      maxGuestsPerProject: dto.maxGuestsPerProject ?? null,
      storageBytes: dto.storageBytes ?? null,
      historyDays: dto.historyDays ?? null,
      ganttEnabled: dto.ganttEnabled,
      advancedSearch: dto.advancedSearch,
      followUpReminders: dto.followUpReminders,
      emailSignature: dto.emailSignature,
      guestsEnabled: dto.guestsEnabled,
    };
  }

  private toDto(plan: Plan, subscriberCount: number): BackOfficePlanDto {
    return {
      id: plan.id,
      name: plan.name,
      code: plan.code,
      priceAmount: plan.priceAmount,
      priceAmountYearly: plan.priceAmountYearly,
      discountPercent: plan.discountPercent,
      currency: plan.currency,
      interval: plan.interval,
      maxUsers: plan.maxUsers,
      limits: plan.limits,
      active: plan.active,
      // Monthly alone is enough to be "linked": Business ships with no yearly price, and
      // reporting it as unlinked would tell the operator checkout is broken when it is not.
      stripeLinked: Boolean(plan.stripeProductId && plan.stripePriceIdMonthly),
      subscriberCount,
      protected: isProtectedCode(plan.code),
      deletedAt: plan.deletedAt,
      createdAt: plan.createdAt,
      updatedAt: plan.updatedAt,
    };
  }
}
