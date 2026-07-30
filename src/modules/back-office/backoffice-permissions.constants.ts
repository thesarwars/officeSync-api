import { BackofficeRole } from './schema/backoffice-user.schema';

/**
 * Back-office permission vocabulary (EPIC-06, STORY-028).
 *
 * EPIC-06 is read-only, so the roles differ only in payload visibility; `staff.manage`
 * is reserved for `super_admin` and unused until a future epic needs it. All five are
 * defined now so later epics get the vocabulary without a migration.
 */
export const BACKOFFICE_PERMISSIONS = [
  'billing.read',
  'organizations.read',
  'events.read',
  'events.payload.read',
  'staff.manage',
] as const;

export type BackofficePermission = (typeof BACKOFFICE_PERMISSIONS)[number];

/**
 * Static role → permission map (EPIC-06, STORY-028). This is the single source of
 * truth — committed in code, never a `role_permissions` table. See
 * `backoffice-users.md` for the authoritative matrix this mirrors.
 */
export const BACKOFFICE_ROLE_PERMISSIONS: Readonly<Record<BackofficeRole, readonly BackofficePermission[]>> =
  Object.freeze({
    read_only: Object.freeze(['billing.read', 'organizations.read', 'events.read'] as const),
    support: Object.freeze(['billing.read', 'organizations.read', 'events.read', 'events.payload.read'] as const),
    finance: Object.freeze(['billing.read', 'organizations.read', 'events.read', 'events.payload.read'] as const),
    engineer: Object.freeze(['billing.read', 'organizations.read', 'events.read', 'events.payload.read'] as const),
    super_admin: Object.freeze([
      'billing.read',
      'organizations.read',
      'events.read',
      'events.payload.read',
      'staff.manage',
    ] as const),
  });

/**
 * The permission list for a role. Deny-by-default: an unrecognized role (which should
 * never occur given the DB column's values, but is not statically excluded by `text`)
 * yields an empty list rather than throwing.
 */
export function permissionsForRole(role: BackofficeRole): readonly BackofficePermission[] {
  // `Object.hasOwn`, not a bare index + `??`: `role` is a plain `text` column with no
  // CHECK constraint, so a row holding `__proto__`/`constructor`/`toString` would
  // otherwise resolve to something off Object.prototype and make `.includes` throw.
  return Object.hasOwn(BACKOFFICE_ROLE_PERMISSIONS, role) ? BACKOFFICE_ROLE_PERMISSIONS[role] : [];
}

/**
 * Whether `role` holds `permission`, per the static map. Deny-by-default for unknown
 * roles or permissions.
 */
export function hasPermission(role: BackofficeRole, permission: BackofficePermission): boolean {
  return permissionsForRole(role).includes(permission);
}
