/**
 * Default Task Statuses (Kanban Stages)
 * These are created automatically for each tenant on first access
 */
export const DEFAULT_TASK_STATUSES = [
  {
    name: 'Brainstorm',
    color: '#8B5CF6',
    order: 1,
  },
  {
    name: 'To Do',
    color: '#3B82F6',
    order: 2,
  },
  {
    name: 'In Progress',
    color: '#F59E0B',
    order: 3,
  },
  {
    name: 'Review',
    color: '#D946EF',
    order: 3,
  },
  {
    name: 'Done',
    color: '#10B981',
    order: 5,
  },
  {
    name: 'On-Hold',
    color: '#EF4444',
    order: 4,
  },
] as const;
