/**
 * Queue names
 * Centralized queue name constants
 */
export const QUEUE_NAMES = {
  ACTIVITY_LOGGER: 'activity-logger',
  EMAIL_SYNC: 'email-sync',
  REMINDERS: 'reminders',
  NOTIFICATIONS: 'notifications',
} as const;

/**
 * Queue job types
 */
export const ACTIVITY_JOB_TYPES = {
  LOG_ACTIVITY: 'log-activity',
  LOG_BATCH: 'log-batch',
} as const;

/**
 * Queue configuration
 */
export const QUEUE_CONFIG = {
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential' as const,
      delay: 2000,
    },
    removeOnComplete: true,
    removeOnFail: false,
  },
  limiter: {
    max: 100,
    duration: 1000,
  },
};
