import { randomInt } from 'crypto';

import { hash, verify } from '@node-rs/argon2';
import type { Algorithm } from '@node-rs/argon2';

/**
 * Back-office password policy (EPIC-06, STORY-028).
 *
 * Shared, framework-free, by the `backoffice:*` CLI (STORY-028) and the STORY-037
 * login/change-password DTOs, so the CLI can never mint a password the API would
 * reject. No Nest imports here — this module must be usable from a plain script.
 */

const MIN_LENGTH = 12;
const MAX_LENGTH = 128;
const MIN_CHARACTER_CLASSES = 3;

const LOWERCASE = 'abcdefghijklmnopqrstuvwxyz';
const UPPERCASE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
const SYMBOLS = '!@#$%^&*()-_=+[]{}?';

const POLICY_MESSAGE =
  `Password must be ${MIN_LENGTH}-${MAX_LENGTH} characters and include at least ` +
  `${MIN_CHARACTER_CLASSES} of the following 4 character types: lowercase letters, ` +
  `uppercase letters, digits, symbols.`;

export interface BackofficePasswordValidationResult {
  valid: boolean;
  message?: string;
}

/**
 * Validates a candidate back-office password against the shared policy: 12-128
 * characters, and at least 3 of the 4 character classes (lowercase, uppercase,
 * digit, symbol) present. On failure, returns the single policy message — never a
 * message naming the specific class that was missing.
 */
export function validateBackofficePassword(password: string): BackofficePasswordValidationResult {
  const classesPresent = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((pattern) => pattern.test(password)).length;

  const valid =
    password.length >= MIN_LENGTH && password.length <= MAX_LENGTH && classesPresent >= MIN_CHARACTER_CLASSES;

  return valid ? { valid: true } : { valid: false, message: POLICY_MESSAGE };
}

/**
 * Generates a random password that always satisfies {@link validateBackofficePassword}.
 * Uses `crypto.randomInt` (a CSPRNG), never `Math.random`. Includes at least one
 * character from all 4 classes — a strict superset of the "at least 3 of 4" rule —
 * then fills the remaining length from the combined pool and shuffles.
 */
export function generateBackofficePassword(): string {
  const length = randomInt(MIN_LENGTH + 4, MIN_LENGTH + 9); // comfortably inside [12, 128]
  const pool = LOWERCASE + UPPERCASE + DIGITS + SYMBOLS;

  const required = [pickFrom(LOWERCASE), pickFrom(UPPERCASE), pickFrom(DIGITS), pickFrom(SYMBOLS)];
  const rest = Array.from({ length: length - required.length }, () => pickFrom(pool));

  return shuffle([...required, ...rest]).join('');
}

/**
 * Argon2id parameters. Kept here rather than at the call sites so the CLI (STORY-028)
 * and the login/change-password paths (STORY-037) cannot drift apart on cost factors —
 * a hash written by one must always be verifiable by the other.
 */
// `Algorithm` is an ambient `const enum` in @node-rs/argon2's declarations, which cannot
// be referenced by value under `isolatedModules`. Annotating the literal against the type
// keeps a mismatched value a compile error.
const ARGON2ID: Algorithm = 2; // Algorithm.Argon2id
const ARGON2_OPTIONS = { algorithm: ARGON2ID } as const;

/** Hashes a back-office password with Argon2id. */
export async function hashBackofficePassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

/**
 * Verifies a password against a stored hash, **failing closed**.
 *
 * `@node-rs/argon2`'s `verify` *throws* on a malformed encoding rather than returning
 * false (e.g. `Invalid hashed password: password hash string missing field`). Left
 * unhandled that surfaces as a 500 echoing the argon2 error — the global exception
 * filter copies `exception.message` for non-HttpExceptions — instead of the generic 401
 * the login contract promises. Any error therefore becomes `false`.
 */
export async function verifyBackofficePassword(hashed: string, password: string): Promise<boolean> {
  try {
    return await verify(hashed, password, ARGON2_OPTIONS);
  } catch {
    return false;
  }
}

function pickFrom(charset: string): string {
  return charset[randomInt(0, charset.length)];
}

/** Fisher-Yates shuffle using a CSPRNG. */
function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
