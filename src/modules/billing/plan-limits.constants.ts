import type { PlanLimits } from './schema/billing.schema';

const GB = 1024 * 1024 * 1024;

/**
 * The Free-tier limits, in code (EPIC-03).
 *
 * Mirrors the `free` plan seeded by `scripts/seed-plans.ts` and is the last-
 * resort fallback for the entitlements service: a workspace with no subscription,
 * a subscription whose plan has no `limits` (e.g. the legacy 'trial' plan), or a
 * DB missing the `free` plan row all resolve to these. So enforcement is never
 * more permissive than Free by accident, and never crashes on a missing row.
 */
export const FREE_LIMITS: PlanLimits = {
  maxUsers: 3,
  maxProjects: 1,
  maxTasks: 50,
  maxGuestsPerProject: 0,
  storageBytes: 1 * GB,
  historyDays: 90,
  ganttEnabled: true,
  advancedSearch: false,
  followUpReminders: false,
  emailSignature: false,
  guestsEnabled: false,
};
