import { gte, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

/**
 * The history-window predicate for a time-bound read (EPIC-03, STORY-020).
 *
 * Returns `gte(column, cutoff)` when the workspace's plan has a history limit
 * (e.g. Free = 90 days), or `undefined` when history is unlimited (`cutoff` is
 * null) — so an unlimited plan adds no predicate and behaves exactly as before.
 * Nothing is deleted; content simply stops matching the read until the plan is
 * upgraded, at which point it reappears.
 *
 * Usage: `pushHistoryCutoff(conditions, table.createdAt, cutoff)`.
 */
export function historyCutoff(column: PgColumn | SQLWrapper, cutoff: Date | null): SQL | undefined {
  return cutoff ? gte(column, cutoff) : undefined;
}

/** Convenience: push the cutoff predicate onto a conditions array when present. */
export function pushHistoryCutoff(
  conditions: (SQL | undefined)[],
  column: PgColumn | SQLWrapper,
  cutoff: Date | null,
): void {
  const predicate = historyCutoff(column, cutoff);
  if (predicate) conditions.push(predicate);
}
