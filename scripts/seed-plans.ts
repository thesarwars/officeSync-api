import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import 'dotenv/config';

import { createDrizzleClient } from '../src/config/database.config';
import type { Database } from '../src/core/db';
import { plans, type PlanLimits } from '../src/modules/billing/schema/billing.schema';
import { FREE_LIMITS } from '../src/modules/billing/plan-limits.constants';

/**
 * STORY-018 seed: the four subscription tiers, source of truth for entitlements.
 *
 * Idempotent — upserts by `plans.code`, so re-running only refreshes values and
 * never duplicates. Limits are DB-configurable: editing a plan's `limits` jsonb
 * (or re-running this seed) changes enforcement with no redeploy. `maxUsers` is
 * kept in sync with `limits.maxUsers` for backward compat (the entitlements
 * service reads `limits`).
 */
const GB = 1024 * 1024 * 1024;

/**
 * Yearly price = 15% off twelve months at the monthly rate (rounded to the
 * nearest cent). Keeps the yearly figure a deterministic function of the
 * monthly price so the two never drift, and matches what the plan cards show.
 */
const yearly = (monthlyCents: number): number => Math.round(monthlyCents * 12 * 0.85);

interface PlanSeed {
  code: string;
  name: string;
  priceAmount: number; // monthly, cents
  priceAmountYearly: number | null; // yearly, cents
  limits: PlanLimits;
}

export const PLAN_SEEDS: PlanSeed[] = [
  {
    code: 'free',
    name: 'Free',
    priceAmount: 0,
    priceAmountYearly: 0,
    // Shared with the entitlements Free-fallback so the two never drift.
    limits: FREE_LIMITS,
  },
  {
    code: 'pro',
    name: 'Pro',
    priceAmount: 1000,
    priceAmountYearly: yearly(1000), // $102/yr (15% off 12× monthly)
    limits: {
      maxUsers: 10,
      maxProjects: 10,
      maxTasks: 500,
      maxGuestsTotal: 10,
      maxGuestsPerProject: 1,
      storageBytes: 5 * GB,
      historyDays: null,
      ganttEnabled: true,
      advancedSearch: true,
      followUpReminders: true,
      emailSignature: true,
      guestsEnabled: true,
    },
  },
  {
    code: 'business',
    name: 'Business',
    priceAmount: 2500,
    priceAmountYearly: yearly(2500), // $255/yr (15% off 12× monthly)
    limits: {
      maxUsers: null,
      maxProjects: null,
      maxTasks: null,
      maxGuestsTotal: null,
      maxGuestsPerProject: null,
      storageBytes: 5 * GB,
      historyDays: null,
      ganttEnabled: true,
      advancedSearch: true,
      followUpReminders: true,
      emailSignature: true,
      guestsEnabled: true,
    },
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    priceAmount: 0, // custom / negotiated
    priceAmountYearly: null,
    limits: {
      maxUsers: null,
      maxProjects: null,
      maxTasks: null,
      maxGuestsTotal: null,
      maxGuestsPerProject: null,
      storageBytes: null,
      historyDays: null,
      ganttEnabled: true,
      advancedSearch: true,
      followUpReminders: true,
      emailSignature: true,
      guestsEnabled: true,
    },
  },
];

export async function seedPlans(db: Database): Promise<number> {
  for (const seed of PLAN_SEEDS) {
    await db
      .insert(plans)
      .values({
        code: seed.code,
        name: seed.name,
        priceAmount: seed.priceAmount,
        priceAmountYearly: seed.priceAmountYearly,
        currency: 'USD',
        interval: 'month',
        maxUsers: seed.limits.maxUsers, // keep legacy column in sync
        limits: seed.limits,
        active: true,
      })
      .onConflictDoUpdate({
        target: plans.code,
        set: {
          name: seed.name,
          priceAmount: seed.priceAmount,
          priceAmountYearly: seed.priceAmountYearly,
          maxUsers: seed.limits.maxUsers,
          limits: seed.limits,
          active: true,
          deletedAt: null,
          updatedAt: sql`now()`,
        },
      });
  }
  return PLAN_SEEDS.length;
}

async function main(): Promise<void> {
  const db = createDrizzleClient(new ConfigService());
  try {
    console.log('Seeding subscription plans (free / pro / business / enterprise)...');
    const count = await seedPlans(db);
    console.log(`Upserted ${count} plan(s) by code. Re-running is a no-op.`);
    process.exit(0);
  } catch (error) {
    console.error('Plan seed failed:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
