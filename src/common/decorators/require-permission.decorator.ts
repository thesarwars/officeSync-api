import { SetMetadata } from '@nestjs/common';
import { BackofficePermission } from '../../modules/back-office/backoffice-permissions.constants';

export const BACKOFFICE_PERMISSION_KEY = 'backofficePermission';

/**
 * Decorator to require a back-office permission on a route
 * Use on `back-office/*` routes guarded by `BackofficePermissionsGuard`, which reads
 * this metadata and checks it against the static role → permission map
 * (`backoffice-permissions.constants.ts`).
 *
 * Deny-by-default applies to the *permission check*, not to its absence: a route that
 * declares a permission its role lacks gets 403, and a missing `request.backofficeUser`
 * gets 403. But a route with **no** `@RequirePermission()` requires only authentication —
 * `BackofficePermissionsGuard` returns true when it finds no metadata. Any route serving
 * data that a role must be able to be denied (the STORY-032 payload detail, for one)
 * therefore MUST carry this decorator explicitly; the controller-level `@UseGuards`
 * protects against unauthenticated access, not against a forgotten permission.
 *
 * Usage: @RequirePermission('billing.read')
 */
export const RequirePermission = (permission: BackofficePermission) =>
  SetMetadata(BACKOFFICE_PERMISSION_KEY, permission);
