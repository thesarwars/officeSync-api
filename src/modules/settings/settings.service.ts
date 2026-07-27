import { Injectable, NotFoundException, ConflictException, Inject } from '@nestjs/common';
import { EntitlementsService } from '../billing/entitlements.service';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { eq, and, isNull } from 'drizzle-orm';
import * as schema from '../../schema';
import { DRIZZLE_CLIENT } from '../../core/db';
import {
  DEFAULT_PROJECT_STATUSES,
  DEFAULT_TASK_STATUSES,
  DEFAULT_PROJECT_LABELS,
  DEFAULT_TASK_LABELS,
  DEFAULT_PROJECT_UPDATE_TYPES,
} from './defaults';
import {
  UpdateProfileSettingsDto,
  UpdateNotificationSettingsDto,
  UpdateGeneralSettingsDto,
  CreateProjectLabelDto,
  UpdateProjectLabelDto,
  CreateTaskLabelDto,
  UpdateTaskLabelDto,
  CreateProjectStatusDto,
  UpdateProjectStatusDto,
  CreateTaskStatusDto,
  UpdateTaskStatusDto,
  CreateProjectUpdateTypeDto,
  UpdateProjectUpdateTypeDto,
} from './dto/settings.dto';

@Injectable()
export class SettingsService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: NodePgDatabase<typeof schema>,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * ==========================================
   * Profile Settings
   * ==========================================
   */
  async getProfileSettings(userId: string) {
    const [user] = await this.db
      .select({
        email: schema.users.email,
        displayName: schema.users.displayName,
        avatarUrl: schema.users.avatarUrl,
      })
      .from(schema.users)
      .where(and(eq(schema.users.id, userId), isNull(schema.users.deletedAt)));

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const [preferences] = await this.db
      .select({
        timezone: schema.userPreferences.timezone,
        signature: schema.userPreferences.signature,
      })
      .from(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, userId));

    return {
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      timezone: preferences?.timezone || null,
      signature: preferences?.signature || null,
    };
  }

  async updateProfileSettings(userId: string, tenantId: string, dto: UpdateProfileSettingsDto) {
    // Feature gate (EPIC-03): a custom email signature is a paid feature.
    if (dto.signature) {
      await this.entitlements.assertFeature(tenantId, 'emailSignature');
    }
    // Update user table fields
    if (dto.displayName || dto.avatarUrl) {
      await this.db
        .update(schema.users)
        .set({
          ...(dto.displayName && { displayName: dto.displayName }),
          ...(dto.avatarUrl && { avatarUrl: dto.avatarUrl }),
        })
        .where(eq(schema.users.id, userId));
    }

    // Update or create user preferences
    if (dto.timezone || dto.signature) {
      const [existing] = await this.db
        .select()
        .from(schema.userPreferences)
        .where(eq(schema.userPreferences.userId, userId));

      if (existing) {
        await this.db
          .update(schema.userPreferences)
          .set({
            ...(dto.timezone && { timezone: dto.timezone }),
            ...(dto.signature && { signature: dto.signature }),
          })
          .where(eq(schema.userPreferences.userId, userId));
      } else {
        await this.db.insert(schema.userPreferences).values({
          userId,
          timezone: dto.timezone,
          signature: dto.signature,
        });
      }
    }

    return this.getProfileSettings(userId);
  }

  /**
   * ==========================================
   * Notification Settings
   * ==========================================
   */
  async getNotificationSettings(userId: string) {
    const [preferences] = await this.db
      .select({ notifications: schema.userPreferences.notifications })
      .from(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, userId));

    return {
      notifications: preferences?.notifications || {},
    };
  }

  async updateNotificationSettings(userId: string, dto: UpdateNotificationSettingsDto) {
    const [existing] = await this.db
      .select()
      .from(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, userId));

    const notificationsUpdate = dto.notifications || {
      emailNotifications: dto.emailNotifications,
      pushNotifications: dto.pushNotifications,
      mentionNotifications: dto.mentionNotifications,
      taskAssignmentNotifications: dto.taskAssignmentNotifications,
      projectAssignmentNotifications: dto.projectAssignmentNotifications,
      newCommentsOnFiles: dto.newCommentsOnFiles,
      workspacePlanRenewal: dto.workspacePlanRenewal,
    };

    if (existing) {
      await this.db
        .update(schema.userPreferences)
        .set({ notifications: notificationsUpdate as any })
        .where(eq(schema.userPreferences.userId, userId));
    } else {
      await this.db.insert(schema.userPreferences).values({
        userId,
        notifications: notificationsUpdate as any,
      });
    }

    return this.getNotificationSettings(userId);
  }

  /**
   * ==========================================
   * General Settings
   * ==========================================
   */
  async getGeneralSettings(tenantId: string) {
    const [preferences] = await this.db
      .select({
        showTaskId: schema.tenantPreferences.showTaskId,
        showTeamIdentifier: schema.tenantPreferences.showTeamIdentifier,
        defaultProjectView: schema.tenantPreferences.defaultProjectView,
        defaultTaskView: schema.tenantPreferences.defaultTaskView,
      })
      .from(schema.tenantPreferences)
      .where(eq(schema.tenantPreferences.tenantId, tenantId));

    if (!preferences) {
      throw new NotFoundException('Tenant preferences not found');
    }

    return preferences;
  }

  async updateGeneralSettings(tenantId: string, dto: UpdateGeneralSettingsDto) {
    await this.db
      .update(schema.tenantPreferences)
      .set({
        ...(dto.showTaskId !== undefined && { showTaskId: dto.showTaskId }),
        ...(dto.showTeamIdentifier !== undefined && { showTeamIdentifier: dto.showTeamIdentifier }),
        ...(dto.defaultProjectView && { defaultProjectView: dto.defaultProjectView }),
        ...(dto.defaultTaskView && { defaultTaskView: dto.defaultTaskView }),
      })
      .where(eq(schema.tenantPreferences.tenantId, tenantId));

    return this.getGeneralSettings(tenantId);
  }

  /**
   * ==========================================
   * Project Labels
   * ==========================================
   */
  async getProjectLabels(tenantId: string) {
    const labels = await this.db
      .select()
      .from(schema.projectLabels)
      .where(and(eq(schema.projectLabels.tenantId, tenantId), isNull(schema.projectLabels.deletedAt)));

    // Auto-create defaults if empty
    if (labels.length === 0) {
      await this.initializeDefaultProjectLabels(tenantId);
      return this.getProjectLabels(tenantId);
    }

    return labels;
  }

  async createProjectLabel(tenantId: string, dto: CreateProjectLabelDto) {
    const [label] = await this.db
      .insert(schema.projectLabels)
      .values({
        tenantId,
        name: dto.name,
        icon: dto.icon,
        color: dto.color,
      })
      .returning();

    return label;
  }

  async updateProjectLabel(tenantId: string, labelId: string, dto: UpdateProjectLabelDto) {
    const [updated] = await this.db
      .update(schema.projectLabels)
      .set({
        ...(dto.name && { name: dto.name }),
        ...(dto.icon !== undefined && { icon: dto.icon }),
        ...(dto.color && { color: dto.color }),
      })
      .where(
        and(
          eq(schema.projectLabels.id, labelId),
          eq(schema.projectLabels.tenantId, tenantId),
          isNull(schema.projectLabels.deletedAt),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundException('Project label not found');
    }

    return updated;
  }

  async deleteProjectLabel(tenantId: string, labelId: string) {
    const [deleted] = await this.db
      .update(schema.projectLabels)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(schema.projectLabels.id, labelId),
          eq(schema.projectLabels.tenantId, tenantId),
          isNull(schema.projectLabels.deletedAt),
        ),
      )
      .returning();

    if (!deleted) {
      throw new NotFoundException('Project label not found');
    }
  }

  /**
   * ==========================================
   * Task Labels
   * ==========================================
   */
  async getTaskLabels(tenantId: string) {
    const labels = await this.db
      .select()
      .from(schema.taskLabels)
      .where(and(eq(schema.taskLabels.tenantId, tenantId), isNull(schema.taskLabels.deletedAt)));

    // Auto-create defaults if empty
    if (labels.length === 0) {
      await this.initializeDefaultTaskLabels(tenantId);
      return this.getTaskLabels(tenantId);
    }

    return labels;
  }

  async createTaskLabel(tenantId: string, dto: CreateTaskLabelDto) {
    const [label] = await this.db
      .insert(schema.taskLabels)
      .values({
        tenantId,
        name: dto.name,
        icon: dto.icon,
        color: dto.color,
      })
      .returning();

    return label;
  }

  async updateTaskLabel(tenantId: string, labelId: string, dto: UpdateTaskLabelDto) {
    const [updated] = await this.db
      .update(schema.taskLabels)
      .set({
        ...(dto.name && { name: dto.name }),
        ...(dto.icon !== undefined && { icon: dto.icon }),
        ...(dto.color && { color: dto.color }),
      })
      .where(
        and(
          eq(schema.taskLabels.id, labelId),
          eq(schema.taskLabels.tenantId, tenantId),
          isNull(schema.taskLabels.deletedAt),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundException('Task label not found');
    }

    return updated;
  }

  async deleteTaskLabel(tenantId: string, labelId: string) {
    const [deleted] = await this.db
      .update(schema.taskLabels)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(schema.taskLabels.id, labelId),
          eq(schema.taskLabels.tenantId, tenantId),
          isNull(schema.taskLabels.deletedAt),
        ),
      )
      .returning();

    if (!deleted) {
      throw new NotFoundException('Task label not found');
    }
  }

  /**
   * ==========================================
   * Project Statuses
   * ==========================================
   */
  async getProjectStatuses(tenantId: string) {
    const statuses = await this.db
      .select()
      .from(schema.projectStatuses)
      .where(and(eq(schema.projectStatuses.tenantId, tenantId), isNull(schema.projectStatuses.deletedAt)))
      .orderBy(schema.projectStatuses.order);

    // Auto-create defaults if empty
    if (statuses.length === 0) {
      await this.initializeDefaultProjectStatuses(tenantId);
      return this.getProjectStatuses(tenantId);
    }

    return statuses;
  }

  async createProjectStatus(tenantId: string, dto: CreateProjectStatusDto) {
    const [status] = await this.db
      .insert(schema.projectStatuses)
      .values({
        tenantId,
        name: dto.name,
        color: dto.color,
        order: dto.order,
        isDefault: dto.isDefault ?? false,
      })
      .returning();

    return status;
  }

  async updateProjectStatus(tenantId: string, statusId: string, dto: UpdateProjectStatusDto) {
    const [updated] = await this.db
      .update(schema.projectStatuses)
      .set({
        ...(dto.name && { name: dto.name }),
        ...(dto.color && { color: dto.color }),
        ...(dto.order !== undefined && { order: dto.order }),
        ...(dto.isDefault !== undefined && { isDefault: dto.isDefault }),
      })
      .where(
        and(
          eq(schema.projectStatuses.id, statusId),
          eq(schema.projectStatuses.tenantId, tenantId),
          isNull(schema.projectStatuses.deletedAt),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundException('Project status not found');
    }

    return updated;
  }

  async deleteProjectStatus(tenantId: string, statusId: string) {
    const [deleted] = await this.db
      .update(schema.projectStatuses)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(schema.projectStatuses.id, statusId),
          eq(schema.projectStatuses.tenantId, tenantId),
          isNull(schema.projectStatuses.deletedAt),
        ),
      )
      .returning();

    if (!deleted) {
      throw new NotFoundException('Project status not found');
    }
  }

  /**
   * ==========================================
   * Task Statuses
   * ==========================================
   */
  async getTaskStatuses(tenantId: string) {
    const statuses = await this.db
      .select()
      .from(schema.taskStatuses)
      .where(and(eq(schema.taskStatuses.tenantId, tenantId), isNull(schema.taskStatuses.deletedAt)))
      .orderBy(schema.taskStatuses.order);

    // Auto-create defaults if empty
    if (statuses.length === 0) {
      await this.initializeDefaultTaskStatuses(tenantId);
      return this.getTaskStatuses(tenantId);
    }

    return statuses;
  }

  async createTaskStatus(tenantId: string, dto: CreateTaskStatusDto) {
    const [status] = await this.db
      .insert(schema.taskStatuses)
      .values({
        tenantId,
        name: dto.name,
        color: dto.color,
        order: dto.order,
        isDefault: dto.isDefault ?? false,
      })
      .returning();

    return status;
  }

  async updateTaskStatus(tenantId: string, statusId: string, dto: UpdateTaskStatusDto) {
    const [updated] = await this.db
      .update(schema.taskStatuses)
      .set({
        ...(dto.name && { name: dto.name }),
        ...(dto.color && { color: dto.color }),
        ...(dto.order !== undefined && { order: dto.order }),
        ...(dto.isDefault !== undefined && { isDefault: dto.isDefault }),
      })
      .where(
        and(
          eq(schema.taskStatuses.id, statusId),
          eq(schema.taskStatuses.tenantId, tenantId),
          isNull(schema.taskStatuses.deletedAt),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundException('Task status not found');
    }

    return updated;
  }

  async deleteTaskStatus(tenantId: string, statusId: string) {
    const [deleted] = await this.db
      .update(schema.taskStatuses)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(schema.taskStatuses.id, statusId),
          eq(schema.taskStatuses.tenantId, tenantId),
          isNull(schema.taskStatuses.deletedAt),
        ),
      )
      .returning();

    if (!deleted) {
      throw new NotFoundException('Task status not found');
    }
  }

  /**
   * ==========================================
   * Project Update Types
   * ==========================================
   */
  async getProjectUpdateTypes(tenantId: string) {
    const updateTypes = await this.db
      .select()
      .from(schema.projectUpdateTypes)
      .where(and(eq(schema.projectUpdateTypes.tenantId, tenantId), isNull(schema.projectUpdateTypes.deletedAt)))
      .orderBy(schema.projectUpdateTypes.order);

    // Auto-create defaults if empty
    if (updateTypes.length === 0) {
      await this.initializeDefaultProjectUpdateTypes(tenantId);
      return this.getProjectUpdateTypes(tenantId);
    }

    return updateTypes;
  }

  async createProjectUpdateType(tenantId: string, dto: CreateProjectUpdateTypeDto) {
    const [updateType] = await this.db
      .insert(schema.projectUpdateTypes)
      .values({
        tenantId,
        name: dto.name,
        icon: dto.icon,
        color: dto.color,
        order: dto.order,
      })
      .returning();

    return updateType;
  }

  async updateProjectUpdateType(tenantId: string, updateTypeId: string, dto: UpdateProjectUpdateTypeDto) {
    const [updated] = await this.db
      .update(schema.projectUpdateTypes)
      .set({
        ...(dto.name && { name: dto.name }),
        ...(dto.icon !== undefined && { icon: dto.icon }),
        ...(dto.color && { color: dto.color }),
        ...(dto.order !== undefined && { order: dto.order }),
      })
      .where(
        and(
          eq(schema.projectUpdateTypes.id, updateTypeId),
          eq(schema.projectUpdateTypes.tenantId, tenantId),
          isNull(schema.projectUpdateTypes.deletedAt),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundException('Project update type not found');
    }

    return updated;
  }

  async deleteProjectUpdateType(tenantId: string, updateTypeId: string) {
    const [deleted] = await this.db
      .update(schema.projectUpdateTypes)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(schema.projectUpdateTypes.id, updateTypeId),
          eq(schema.projectUpdateTypes.tenantId, tenantId),
          isNull(schema.projectUpdateTypes.deletedAt),
        ),
      )
      .returning();

    if (!deleted) {
      throw new NotFoundException('Project update type not found');
    }
  }

  /**
   * ==========================================
   * Private Helper Methods - Initialize Defaults
   * ==========================================
   */

  private async initializeDefaultProjectStatuses(tenantId: string): Promise<void> {
    await this.db.insert(schema.projectStatuses).values(
      DEFAULT_PROJECT_STATUSES.map((status) => ({
        tenantId,
        ...status,
      })),
    );
  }

  private async initializeDefaultTaskStatuses(tenantId: string): Promise<void> {
    await this.db.insert(schema.taskStatuses).values(
      DEFAULT_TASK_STATUSES.map((status) => ({
        tenantId,
        ...status,
      })),
    );
  }

  private async initializeDefaultProjectLabels(tenantId: string): Promise<void> {
    await this.db.insert(schema.projectLabels).values(
      DEFAULT_PROJECT_LABELS.map((label) => ({
        tenantId,
        ...label,
      })),
    );
  }

  private async initializeDefaultTaskLabels(tenantId: string): Promise<void> {
    await this.db.insert(schema.taskLabels).values(
      DEFAULT_TASK_LABELS.map((label) => ({
        tenantId,
        ...label,
      })),
    );
  }

  private async initializeDefaultProjectUpdateTypes(tenantId: string): Promise<void> {
    await this.db.insert(schema.projectUpdateTypes).values(
      DEFAULT_PROJECT_UPDATE_TYPES.map((update) => ({
        tenantId,
        ...update,
      })),
    );
  }
}
