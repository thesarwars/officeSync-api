/**
 * Invitation status enum
 */
export enum InviteStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  CANCELLED = 'cancelled',
  EXPIRED = 'expired',
}

/**
 * Invitation configuration constants
 */
export const INVITE_CONFIG = {
  // Default expiration time in days
  EXPIRATION_DAYS: 7,

  // Minimum time between email sends (in minutes)
  RESEND_RATE_LIMIT_MINUTES: 5,

  // Token length in bytes (will be hex encoded, so actual length is 2x)
  TOKEN_BYTES: 32,
} as const;

/**
 * Statuses that allow resending invitation emails
 */
export const RESENDABLE_STATUSES = [InviteStatus.PENDING, InviteStatus.EXPIRED] as const;
