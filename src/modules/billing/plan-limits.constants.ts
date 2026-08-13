import type { PlanLimits } from './schema/billing.schema';

const GB = 1024 * 1024 * 1024;

/**
 * The Free-tier limits, in code (EPIC-03).
 *
 * Mirrors the `free` plan seeded by `drizzle/0029_seed_plans.sql` and is the last-
 * resort fallback for the entitlements service: a workspace with no subscription,
 * a subscription whose plan has no `limits`, or a DB missing the `free` plan row
 * all resolve to these. So enforcement is never more permissive than Free by
 * accident, and never crashes on a missing row.
 *
 * Since the trial plan was removed, this is also what a brand-new workspace gets:
 * `BillingService.createDefaultSubscription` provisions the `free` plan, and uses
 * these limits to recreate that row if a database is missing it entirely.
 */
export const FREE_LIMITS: PlanLimits = {
  maxUsers: 3,
  maxProjects: 1,
  maxTasks: 50,
  maxGuestsTotal: 0,
  maxGuestsPerProject: 0,
  storageBytes: 1 * GB,
  historyDays: 90,
  ganttEnabled: true,
  advancedSearch: false,
  followUpReminders: false,
  emailSignature: false,
  guestsEnabled: false,
};
