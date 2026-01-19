import { SPECIFIC_ACTIONS } from './constants/action-types';

/**
 * Change detection result
 */
export interface DetectedChange {
  action: string;
  payload: Record<string, any>;
}

/**
 * Compare two values and determine if they're different
 */
function hasChanged(oldVal: any, newVal: any): boolean {
  // Handle null/undefined cases
  if (oldVal === newVal) return false;
  if (oldVal == null && newVal == null) return false;
  if (oldVal == null || newVal == null) return true;

  // Handle arrays
  if (Array.isArray(oldVal) && Array.isArray(newVal)) {
    if (oldVal.length !== newVal.length) return true;
    return JSON.stringify([...oldVal].sort()) !== JSON.stringify([...newVal].sort());
  }

  // Handle objects (Date, etc.)
  if (oldVal instanceof Date && newVal instanceof Date) {
    return oldVal.getTime() !== newVal.getTime();
  }

  return oldVal !== newVal;
}

/**
 * Detect changes between old and new project/task states
 * Returns array of granular activity changes
 */
export function detectChanges(
  oldEntity: Record<string, any>,
  newEntity: Record<string, any>,
  entityType: 'project' | 'task',
): DetectedChange[] {
  const changes: DetectedChange[] = [];

  // Status changed
  if (hasChanged(oldEntity.statusId, newEntity.statusId)) {
    changes.push({
      action: SPECIFIC_ACTIONS.STATUS_CHANGED,
      payload: {
        field: 'status',
        oldValue: oldEntity.statusId,
        newValue: newEntity.statusId,
      },
    });
  }

  // Priority changed
  if (hasChanged(oldEntity.priority, newEntity.priority)) {
    changes.push({
      action: SPECIFIC_ACTIONS.PRIORITY_CHANGED,
      payload: {
        field: 'priority',
        oldValue: oldEntity.priority,
        newValue: newEntity.priority,
      },
    });
  }

  // Lead changed (project only)
  if (entityType === 'project' && hasChanged(oldEntity.leadId, newEntity.leadId)) {
    changes.push({
      action: SPECIFIC_ACTIONS.LEAD_CHANGED,
      payload: {
        field: 'lead',
        oldValue: oldEntity.leadId,
        newValue: newEntity.leadId,
      },
    });
  }

  // Team changed
  if (hasChanged(oldEntity.teamId, newEntity.teamId)) {
    changes.push({
      action: SPECIFIC_ACTIONS.TEAM_CHANGED,
      payload: {
        field: 'team',
        oldValue: oldEntity.teamId,
        newValue: newEntity.teamId,
      },
    });
  }

  // Assignees changed (array comparison)
  if (hasChanged(oldEntity.assignees, newEntity.assignees)) {
    const oldAssignees = oldEntity.assignees || [];
    const newAssignees = newEntity.assignees || [];

    const added = newAssignees.filter((id: string) => !oldAssignees.includes(id));
    const removed = oldAssignees.filter((id: string) => !newAssignees.includes(id));

    added.forEach((userId: string) => {
      changes.push({
        action: SPECIFIC_ACTIONS.ASSIGNEE_ADDED,
        payload: {
          userId,
        },
      });
    });

    removed.forEach((userId: string) => {
      changes.push({
        action: SPECIFIC_ACTIONS.ASSIGNEE_REMOVED,
        payload: {
          userId,
        },
      });
    });
  }

  // Budget changed
  if (hasChanged(oldEntity.budget, newEntity.budget)) {
    changes.push({
      action: SPECIFIC_ACTIONS.BUDGET_CHANGED,
      payload: {
        field: 'budget',
        oldValue: oldEntity.budget,
        newValue: newEntity.budget,
      },
    });
  }

  // Dates changed
  const startChanged = hasChanged(oldEntity.startDate, newEntity.startDate);
  const endChanged = hasChanged(oldEntity.endDate, newEntity.endDate);

  if (startChanged || endChanged) {
    changes.push({
      action: SPECIFIC_ACTIONS.DATES_CHANGED,
      payload: {
        field: 'dates',
        oldValue: {
          startDate: oldEntity.startDate,
          endDate: oldEntity.endDate,
        },
        newValue: {
          startDate: newEntity.startDate,
          endDate: newEntity.endDate,
        },
      },
    });
  }

  // Parent task changed (task only)
  if (entityType === 'task' && hasChanged(oldEntity.parentTaskId, newEntity.parentTaskId)) {
    changes.push({
      action: SPECIFIC_ACTIONS.PARENT_CHANGED,
      payload: {
        field: 'parentTask',
        oldValue: oldEntity.parentTaskId,
        newValue: newEntity.parentTaskId,
      },
    });
  }

  // Project changed (task only)
  if (entityType === 'task' && hasChanged(oldEntity.projectId, newEntity.projectId)) {
    changes.push({
      action: SPECIFIC_ACTIONS.PROJECT_CHANGED,
      payload: {
        field: 'project',
        oldValue: oldEntity.projectId,
        newValue: newEntity.projectId,
      },
    });
  }

  // Generic field changes (name, description, etc.) - if no specific changes detected
  const genericFields = ['name', 'identifier', 'description', 'shortSummary', 'icon'];
  const hasGenericChanges = genericFields.some((field) => hasChanged(oldEntity[field], newEntity[field]));

  if (hasGenericChanges && changes.length === 0) {
    const changedFields: Record<string, { oldValue: any; newValue: any }> = {};

    genericFields.forEach((field) => {
      if (hasChanged(oldEntity[field], newEntity[field])) {
        changedFields[field] = {
          oldValue: oldEntity[field],
          newValue: newEntity[field],
        };
      }
    });

    changes.push({
      action: 'updated',
      payload: {
        changes: changedFields,
      },
    });
  }

  return changes;
}

/**
 * Create payload for simple actions (create, delete)
 */
export function createSimplePayload(entity: Record<string, any>, entityType: 'project' | 'task'): Record<string, any> {
  return {
    [entityType]: {
      id: entity.id,
      name: entity.name,
      identifier: entity.identifier || entity.taskIdentifier,
    },
  };
}

/**
 * Sanitize payload - limit size and remove sensitive data
 */
export function sanitizePayload(payload: Record<string, any>, maxSize: number = 5000): Record<string, any> {
  const sanitized = { ...payload };

  // Remove sensitive fields if present
  const sensitiveFields = ['password', 'token', 'secret', 'accessToken', 'refreshToken'];
  sensitiveFields.forEach((field) => {
    if (sanitized[field]) {
      delete sanitized[field];
    }
  });

  // Check size and truncate if needed
  const payloadString = JSON.stringify(sanitized);
  if (payloadString.length > maxSize) {
    // Truncate description or large text fields
    if (sanitized.description && sanitized.description.length > 500) {
      sanitized.description = sanitized.description.substring(0, 500) + '...';
    }
    if (sanitized.body && sanitized.body.length > 500) {
      sanitized.body = sanitized.body.substring(0, 500) + '...';
    }
  }

  return sanitized;
}
