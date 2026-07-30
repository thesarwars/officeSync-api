import { verify } from '@node-rs/argon2';

import {
  generateBackofficePassword,
  hashBackofficePassword,
  verifyBackofficePassword,
} from './backoffice-password.util';

/**
 * STORY-028 Test Scenario 7: "Argon2 — hash/verify round-trip; a tampered encoding fails
 * closed rather than throwing."
 *
 * The fail-closed half is not academic. `@node-rs/argon2`'s `verify` throws on a
 * malformed encoding instead of returning false, and the global exception filter copies
 * `exception.message` onto the response for non-HttpExceptions — so an unwrapped call
 * would turn a row with a corrupt `password_hash` into a 500 echoing the argon2 error,
 * where STORY-037's login contract requires a generic 401.
 */
describe('STORY-028 Argon2id password hashing', () => {
  // Argon2 is deliberately slow; a handful of hashes comfortably exceeds jest's default.
  jest.setTimeout(30_000);

  describe('round-trip', () => {
    it('verifies the password it hashed', async () => {
      const password = generateBackofficePassword();
      const hashed = await hashBackofficePassword(password);

      await expect(verifyBackofficePassword(hashed, password)).resolves.toBe(true);
    });

    it('produces an Argon2id encoding, not Argon2i or Argon2d', async () => {
      const hashed = await hashBackofficePassword(generateBackofficePassword());

      expect(hashed.startsWith('$argon2id$')).toBe(true);
    });

    it('salts, so the same password hashes differently every time', async () => {
      const password = generateBackofficePassword();
      const [first, second] = await Promise.all([hashBackofficePassword(password), hashBackofficePassword(password)]);

      expect(first).not.toEqual(second);
      await expect(verifyBackofficePassword(first, password)).resolves.toBe(true);
      await expect(verifyBackofficePassword(second, password)).resolves.toBe(true);
    });

    it('rejects the wrong password', async () => {
      const hashed = await hashBackofficePassword('Correct-Horse-Battery-1');

      await expect(verifyBackofficePassword(hashed, 'Correct-Horse-Battery-2')).resolves.toBe(false);
      await expect(verifyBackofficePassword(hashed, '')).resolves.toBe(false);
    });
  });

  describe('fails closed on a malformed stored hash', () => {
    const malformed = [
      ['not a hash at all', 'not-a-real-hash'],
      ['empty string', ''],
      ['truncated encoding', '$argon2id$v=19$m=19456,t=2,p=1$'],
      ['wrong algorithm marker', '$bcrypt$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$c29tZWhhc2g'],
      ['salt/hash segments removed', '$argon2id$v=19$m=19456,t=2,p=1'],
      ['plausible but corrupt base64', '$argon2id$v=19$m=19456,t=2,p=1$!!!!!!!!$!!!!!!!!'],
    ];

    it.each(malformed)('returns false rather than throwing: %s', async (_label, hashed) => {
      await expect(verifyBackofficePassword(hashed, 'AnyPassword-123')).resolves.toBe(false);
    });

    it('the underlying library really does throw, so the wrapper is load-bearing', async () => {
      await expect(verify('not-a-real-hash', 'AnyPassword-123')).rejects.toThrow(/Invalid hashed password/);
    });
  });
});
