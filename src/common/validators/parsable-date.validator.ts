import { registerDecorator } from 'class-validator';
import type { ValidationOptions } from 'class-validator';

/**
 * An ISO-8601 date string that JavaScript can actually parse.
 *
 * `@IsDateString()` delegates to validator.js's `isISO8601`, which accepts the ordinal
 * (`2026-366`), week (`2026-W53`) and basic (`20260231`) forms of the standard. `new Date()`
 * returns `Invalid Date` for all of them. A query param that passes validation and then fails
 * to parse reaches Drizzle as an invalid `Date`, whose `mapToDriverValue` calls
 * `.toISOString()` and throws `RangeError: Invalid time value` — so the request 500s with the
 * failed SQL in the response body instead of returning the 400 a malformed date deserves.
 *
 * This narrows the accepted set to what the calling code can consume. Use it anywhere a
 * validated date string is handed to `new Date()`.
 */
export function IsParsableDateString(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    registerDecorator({
      name: 'isParsableDateString',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'string' || value.trim() === '') return false;
          return !Number.isNaN(new Date(value).getTime());
        },
        defaultMessage(): string {
          return `${propertyName} must be an ISO 8601 date string that resolves to a real instant`;
        },
      },
    });
  };
}

/**
 * Interprets a validated range bound as an instant.
 *
 * A **date-only** value (`2026-05-01`) parses to midnight UTC, which makes an inclusive `to`
 * bound exclude that entire day's events — three events on 2026-05-01 and `?to=2026-05-01`
 * returns the one at 00:00:00. Both range params are documented inclusive, so a date-only
 * upper bound is extended to the last millisecond of that day. A value carrying a time is
 * taken exactly as given.
 */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function parseRangeBound(value: string, edge: 'start' | 'end'): Date {
  const parsed = new Date(value);
  if (edge === 'end' && DATE_ONLY.test(value)) {
    return new Date(parsed.getTime() + 24 * 60 * 60 * 1000 - 1);
  }
  return parsed;
}
