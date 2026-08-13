import { BackofficeRole } from './schema/backoffice-user.schema';
import {
  BACKOFFICE_PERMISSIONS,
  BACKOFFICE_ROLE_PERMISSIONS,
  BackofficePermission,
  hasPermission,
  permissionsForRole,
} from './backoffice-permissions.constants';
import { generateBackofficePassword, validateBackofficePassword } from './backoffice-password.util';

describe('backoffice-permissions.constants', () => {
  const THREE_READS: readonly BackofficePermission[] = ['billing.read', 'organizations.read', 'events.read'];
  const THREE_READS_PLUS_PAYLOAD: readonly BackofficePermission[] = [...THREE_READS, 'events.payload.read'];

  it('grants read_only exactly the three reads, no payload, no staff.manage', () => {
    expect(permissionsForRole('read_only')).toEqual(THREE_READS);
  });

  it.each<BackofficeRole>(['support', 'engineer'])(
    'grants %s the three reads plus events.payload.read, and no write permission',
    (role) => {
      expect(permissionsForRole(role)).toEqual(THREE_READS_PLUS_PAYLOAD);
    },
  );

  it('grants finance the reads plus plans.manage, but not staff.manage', () => {
    expect(permissionsForRole('finance')).toEqual([...THREE_READS_PLUS_PAYLOAD, 'plans.manage']);
  });

  it('grants super_admin every permission, including staff.manage', () => {
    expect(permissionsForRole('super_admin')).toEqual(BACKOFFICE_PERMISSIONS);
  });

  it.each<BackofficeRole>(['read_only', 'support', 'engineer'])(
    'denies %s plans.manage — reading billing must not imply repricing it',
    (role) => {
      expect(hasPermission(role, 'plans.manage')).toBe(false);
    },
  );

  it('returns an empty list for an unrecognized role (deny by default)', () => {
    const unknownRole = 'auditor' as BackofficeRole;
    expect(permissionsForRole(unknownRole)).toEqual([]);
  });

  it('hasPermission agrees with permissionsForRole for every role/permission pair', () => {
    for (const role of Object.keys(BACKOFFICE_ROLE_PERMISSIONS) as BackofficeRole[]) {
      for (const permission of BACKOFFICE_PERMISSIONS) {
        expect(hasPermission(role, permission)).toBe(permissionsForRole(role).includes(permission));
      }
    }
  });

  it('hasPermission denies an unrecognized role for every permission', () => {
    const unknownRole = 'auditor' as BackofficeRole;
    for (const permission of BACKOFFICE_PERMISSIONS) {
      expect(hasPermission(unknownRole, permission)).toBe(false);
    }
  });

  it('is frozen and cannot be mutated at runtime', () => {
    expect(Object.isFrozen(BACKOFFICE_ROLE_PERMISSIONS)).toBe(true);
    expect(Object.isFrozen(BACKOFFICE_ROLE_PERMISSIONS.read_only)).toBe(true);
    const mutableReadOnly = BACKOFFICE_ROLE_PERMISSIONS.read_only as string[];
    expect(() => mutableReadOnly.push('staff.manage')).toThrow(TypeError);
  });
});

describe('backoffice-password.util', () => {
  describe('validateBackofficePassword', () => {
    it('rejects a password shorter than 12 characters', () => {
      const result = validateBackofficePassword('Ab1!Ab1!Ab1');
      expect(result.valid).toBe(false);
      expect(result.message).toBeDefined();
    });

    it('rejects a password longer than 128 characters', () => {
      const result = validateBackofficePassword('Aa1!'.repeat(33));
      expect(result.valid).toBe(false);
    });

    it('rejects a password with fewer than 3 of the 4 character classes', () => {
      // lowercase + uppercase only — 2 classes.
      const result = validateBackofficePassword('AbcdefghijklmnopqrstuvwXYZ');
      expect(result.valid).toBe(false);
      expect(result.message).toEqual(expect.stringContaining('at least'));
    });

    it('accepts a password meeting length and 3-of-4 class requirements', () => {
      expect(validateBackofficePassword('Abcdefghij1!').valid).toBe(true);
    });

    it('accepts a password satisfying exactly 3 classes (no symbols)', () => {
      expect(validateBackofficePassword('Abcdefghij12').valid).toBe(true);
    });

    it('does not reveal which specific character class was missing', () => {
      const result = validateBackofficePassword('alllowercaseandtoolongornot');
      expect(result.valid).toBe(false);
      expect(result.message).not.toMatch(
        /lowercase is missing|uppercase is missing|digit is missing|symbol is missing/i,
      );
    });
  });

  describe('generateBackofficePassword', () => {
    it('always produces a password accepted by validateBackofficePassword', () => {
      for (let i = 0; i < 200; i++) {
        const password = generateBackofficePassword();
        const result = validateBackofficePassword(password);
        expect(result.valid).toBe(true);
      }
    });

    it('does not rely on Math.random', () => {
      const originalRandom = Math.random;
      let called = false;
      Math.random = () => {
        called = true;
        return originalRandom();
      };

      try {
        generateBackofficePassword();
      } finally {
        Math.random = originalRandom;
      }

      expect(called).toBe(false);
    });
  });
});
