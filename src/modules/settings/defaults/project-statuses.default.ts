/**
 * Default Project Statuses (Kanban Stages)
 * These are created automatically for each tenant on first access
 */
export const DEFAULT_PROJECT_STATUSES = [
  {
    name: 'Planning',
    color: '#3B82F6',
    order: 2,
  },
  {
    name: 'In Progress',
    color: '#F59E0B',
    order: 3,
  },
  {
    name: 'Completed',
    color: '#10B981',
    order: 6,
  },
] as const;
