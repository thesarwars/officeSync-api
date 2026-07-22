/**
 * Upper bound on rows returned by list endpoints that accept no pagination.
 *
 * These endpoints return a tenant's entire table and then run a per-row
 * transform over the result, so an unusually large tenant can exhaust memory or
 * the connection pool. The ceiling is deliberately far above any real tenant:
 * it is a backstop against runaway growth, not a pagination policy, and the
 * "return everything" contract is unchanged for real traffic.
 *
 * Raise it rather than letting it truncate. Hitting it is logged as a warning
 * so the ceiling is visible before it becomes a silent data cut.
 */
export const LIST_SAFETY_CEILING = 5000;
