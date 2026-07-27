import { ForbiddenException } from '@nestjs/common';

/**
 * Thrown when a limit-bound action is blocked by the workspace's plan (EPIC-03).
 * Carries a machine-readable `code` (e.g. LIMIT_PROJECTS) alongside the message
 * so the client can show the right "upgrade" prompt; the exception filter copies
 * `code` into the response body. 403 (not 402) — the action is forbidden on the
 * current plan; EPIC-04 owns payment (402) flows.
 */
export class EntitlementException extends ForbiddenException {
  constructor(code: string, message: string) {
    super({ code, message, error: 'Forbidden' });
  }
}

/** Machine codes surfaced to the client for limit/feature blocks. */
export const ENTITLEMENT_CODES = {
  project: 'LIMIT_PROJECTS',
  task: 'LIMIT_TASKS',
  user: 'LIMIT_USERS',
  guest: 'LIMIT_GUESTS',
  storage: 'LIMIT_STORAGE',
  feature: 'FEATURE_DISABLED',
} as const;
