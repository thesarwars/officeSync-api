import type { Request } from 'express';

import type { BackofficeRole } from './schema/backoffice-user.schema';

/**
 * The `backoffice_users` row loaded by `BackofficeAuthGuard` and attached to
 * `request.backofficeUser` (EPIC-06, STORY-028).
 *
 * Deliberately excludes `passwordHash` and `mfaSecret` — those must never leave the
 * database layer, let alone land on the request object. See ADR-001: this is a
 * separate staff identity, never joined to `users`.
 */
export interface BackofficeUserContext {
  id: string;
  email: string;
  fullName: string;
  role: BackofficeRole;
  isActive: boolean;
  mustChangePassword: boolean;
}

/**
 * Request shape after `BackofficeAuthGuard` has run. `backofficeUser` is present once
 * authentication succeeds; `BackofficePermissionsGuard` and back-office controllers
 * read it from here instead of re-deriving it.
 */
export type RequestWithBackofficeUser = Request & {
  backofficeUser?: BackofficeUserContext;
};
