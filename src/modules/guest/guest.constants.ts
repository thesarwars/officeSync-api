/**
 * Guest passwordless auth configuration (EPIC-02, STORY-014).
 *
 * Mirrors INVITE_CONFIG so the magic-link flow reuses the invite token mechanics
 * (random token → email → verify → consume) without introducing a new pattern.
 */
export const GUEST_AUTH_CONFIG = {
  /** Raw token length in bytes (hex-encoded, so the emailed token is 2× this). */
  TOKEN_BYTES: 32,

  /** How long a magic link is valid, in minutes. Short-lived and single-use. */
  TOKEN_TTL_MINUTES: 15,

  /** Rate-limit window and cap on link requests per email, to curb abuse. */
  REQUEST_RATE_LIMIT_WINDOW_MINUTES: 15,
  REQUEST_RATE_LIMIT_MAX: 5,
} as const;
