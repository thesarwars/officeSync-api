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

/**
 * Limits for the onboarding trial plan (EPIC-03). A newly-onboarded workspace
 * gets a generous, Pro-equivalent trial so it can actually be evaluated —
 * without this the trial plan had null limits and silently resolved to Free
 * (1 project, no guests) the moment enforcement went live. The trial plan is
 * kept `active: false` so it never appears in the public plan catalog; EPIC-04
 * downgrades to Free when the trial ends.
 */
export const TRIAL_LIMITS: PlanLimits = {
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
};
