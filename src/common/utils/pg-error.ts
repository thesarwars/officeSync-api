/** Postgres unique-violation SQLSTATE. */
const UNIQUE_VIOLATION = '23505';

/**
 * Whether an error is a Postgres unique violation, optionally on a named constraint.
 *
 * drizzle wraps every driver error in `DrizzleQueryError`, which carries only
 * `query`, `params` and `cause` — the pg fields live on `cause`. A naive
 * `err.code === '23505'` check therefore never matches, and the wrapper is
 * rethrown as a 500 whose message is the SQL text *and its parameter values*.
 */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const candidates: unknown[] = [err, (err as { cause?: unknown } | undefined)?.cause];

  return candidates.some((candidate) => {
    const e = candidate as { code?: string; constraint?: string } | undefined;
    return e?.code === UNIQUE_VIOLATION && (constraint === undefined || e.constraint === constraint);
  });
}
