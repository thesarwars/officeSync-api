/**
 * Default Project Updates (Update Types/Categories)
 * These are created automatically for each tenant on first access
 * Icons can be pre-uploaded icon URLs or null
 */
export const DEFAULT_PROJECT_UPDATE_TYPES = [
  {
    name: 'At Risk',
    icon: 'at-risk',
    color: '#EF4444',
  },
  {
    name: 'On Track',
    icon: 'on-track',
    color: '#10B981',
  },
  {
    name: 'Off Track',
    icon: 'off-track',
    color: '#F59E0B',
  },
] as const;
