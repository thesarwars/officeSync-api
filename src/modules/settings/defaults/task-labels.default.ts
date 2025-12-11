/**
 * Default Task Labels
 * These are created automatically for each tenant on first access
 * Icons can be pre-uploaded icon URLs or null
 */
export const DEFAULT_TASK_LABELS = [
  {
    name: 'Bug',
    icon: null,
    color: '#EF4444',
  },
  {
    name: 'Feature',
    icon: null,
    color: '#3B82F6',
  },
  {
    name: 'Testing',
    icon: null,
    color: '#8B5CF6',
  },
] as const;
