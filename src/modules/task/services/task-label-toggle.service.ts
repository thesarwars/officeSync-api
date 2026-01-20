import { Injectable, Inject, NotFoundException, Logger } from '@nestjs/common';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { taskLabelToggles } from '../../settings/schema/toggles.schema';
import { taskLabels } from '../../settings/schema/settings.schema';
import { tasks } from '../schema/task.schema';
import { users } from '../../user/schema/user.schema';
import { TaskLabelToggleResponseDto, LabelDto, LabelToggleUserDto } from '../dto/label-toggle.dto';

/**
 * Task Label Toggle Service
 * Handles label activation/deactivation for tasks with full history tracking
 */
@Injectable()
export class TaskLabelToggleService {
  private readonly logger = new Logger(TaskLabelToggleService.name);

  constructor(@Inject(DRIZZLE_CLIENT) private readonly db: Database) {}

  /**
   * Get all currently active labels for a task
   * Returns labels with populated user and label objects
   */
  async getActiveLabels(tenantId: string, taskId: string): Promise<TaskLabelToggleResponseDto[]> {
    this.logger.log(`Getting active labels for task: ${taskId}`);

    // Verify task exists and belongs to tenant
    await this.verifyTaskBelongsToTenant(tenantId, taskId);

    // Get all active label toggles with joined label and user data
    const activeToggles = await this.db
      .select({
        toggle: taskLabelToggles,
        label: taskLabels,
        activatedByUser: users,
      })
      .from(taskLabelToggles)
      .leftJoin(taskLabels, eq(taskLabelToggles.labelId, taskLabels.id))
      .leftJoin(users, eq(taskLabelToggles.activatedBy, users.id))
      .where(
        and(
          eq(taskLabelToggles.taskId, taskId),
          eq(taskLabelToggles.isActive, true),
          isNull(taskLabelToggles.deletedAt),
          isNull(taskLabels.deletedAt),
        ),
      );

    // Fetch deactivatedBy users separately for active toggles (should be null but handle if exists)
    const result = await Promise.all(
      activeToggles.map(async (row) => {
        let deactivatedByUser = null as any;
        if (row.toggle.deactivatedBy) {
          const [user] = await this.db
            .select()
            .from(users)
            .where(eq(users.id, row.toggle.deactivatedBy))
            .limit(1);
          deactivatedByUser = user;
        }
        return { ...row, deactivatedByUser };
      }),
    );

    return result.map((row) => this.transformToResponseDto(row));
  }

  /**
   * Toggle a label on/off for a task
   * If active: deactivate it
   * If inactive or doesn't exist: activate it
   */
  async toggleLabel(
    tenantId: string,
    taskId: string,
    labelId: string,
    userId: string,
  ): Promise<TaskLabelToggleResponseDto> {
    this.logger.log(`Toggling label ${labelId} for task: ${taskId}`);

    // Verify task belongs to tenant
    await this.verifyTaskBelongsToTenant(tenantId, taskId);

    // Validate label exists and belongs to tenant
    await this.validateLabelExists(tenantId, labelId);

    // Check if there's an active toggle record
    const [existingToggle] = await this.db
      .select()
      .from(taskLabelToggles)
      .where(
        and(
          eq(taskLabelToggles.taskId, taskId),
          eq(taskLabelToggles.labelId, labelId),
          eq(taskLabelToggles.isActive, true),
          isNull(taskLabelToggles.deletedAt),
        ),
      )
      .limit(1);

    if (existingToggle) {
      // Label is currently active - deactivate it
      const [updatedToggle] = await this.db
        .update(taskLabelToggles)
        .set({
          isActive: false,
          activeTo: new Date(),
          deactivatedBy: userId,
          updatedAt: new Date(),
        })
        .where(eq(taskLabelToggles.id, existingToggle.id))
        .returning();

      this.logger.log(`Deactivated label ${labelId} for task: ${taskId}`);
      return this.getToggleWithRelations(updatedToggle.id);
    } else {
      // Label is not active - activate it
      const [newToggle] = await this.db
        .insert(taskLabelToggles)
        .values({
          taskId,
          labelId,
          isActive: true,
          activeFrom: new Date(),
          activeTo: null,
          activatedBy: userId,
          deactivatedBy: null,
        })
        .returning();

      this.logger.log(`Activated label ${labelId} for task: ${taskId}`);
      return this.getToggleWithRelations(newToggle.id);
    }
  }

  /**
   * Activate multiple labels for a task (used during task creation)
   */
  async activateLabels(tenantId: string, taskId: string, labelIds: string[], userId: string): Promise<void> {
    if (!labelIds || labelIds.length === 0) {
      return;
    }

    this.logger.log(`Activating ${labelIds.length} label(s) for task: ${taskId}`);

    // Validate all labels exist and belong to tenant
    for (const labelId of labelIds) {
      await this.validateLabelExists(tenantId, labelId);
    }

    // Create toggle records for each label
    const toggleValues = labelIds.map((labelId) => ({
      taskId,
      labelId,
      isActive: true,
      activeFrom: new Date(),
      activeTo: null,
      activatedBy: userId,
      deactivatedBy: null,
    }));

    await this.db.insert(taskLabelToggles).values(toggleValues);

    this.logger.log(`Successfully activated ${labelIds.length} label(s) for task: ${taskId}`);
  }

  /**
   * Validate that a label exists and is active (not soft-deleted) in the tenant
   */
  async validateLabelExists(tenantId: string, labelId: string): Promise<void> {
    const [label] = await this.db
      .select()
      .from(taskLabels)
      .where(and(eq(taskLabels.id, labelId), eq(taskLabels.tenantId, tenantId), isNull(taskLabels.deletedAt)))
      .limit(1);

    if (!label) {
      throw new NotFoundException(`Label with ID ${labelId} not found or does not belong to this tenant`);
    }
  }

  /**
   * Verify that a task exists and belongs to the tenant
   */
  private async verifyTaskBelongsToTenant(tenantId: string, taskId: string): Promise<void> {
    const [task] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!task) {
      throw new NotFoundException(`Task with ID ${taskId} not found or does not belong to this tenant`);
    }
  }

  /**
   * Get a toggle record with all relations populated
   */
  private async getToggleWithRelations(toggleId: string): Promise<TaskLabelToggleResponseDto> {
    const [result] = await this.db
      .select({
        toggle: taskLabelToggles,
        label: taskLabels,
        activatedByUser: users,
      })
      .from(taskLabelToggles)
      .leftJoin(taskLabels, eq(taskLabelToggles.labelId, taskLabels.id))
      .leftJoin(users, eq(taskLabelToggles.activatedBy, users.id))
      .where(eq(taskLabelToggles.id, toggleId))
      .limit(1);

    if (!result) {
      throw new NotFoundException(`Toggle record not found`);
    }

    // If there's a deactivatedBy user, fetch it separately
    let deactivatedByUser = null as any;
    if (result.toggle.deactivatedBy) {
      const [deactivatedUser] = await this.db
        .select()
        .from(users)
        .where(eq(users.id, result.toggle.deactivatedBy))
        .limit(1);
      deactivatedByUser = deactivatedUser;
    }

    return this.transformToResponseDto({ ...result, deactivatedByUser });
  }

  /**
   * Transform database row to response DTO with populated objects
   */
  private transformToResponseDto(row: any): TaskLabelToggleResponseDto {
    const labelDto: LabelDto = {
      id: row.label.id,
      name: row.label.name,
      icon: row.label.icon,
      color: row.label.color,
    };

    const activatedByDto: LabelToggleUserDto = {
      id: row.activatedByUser.id,
      displayName: row.activatedByUser.displayName,
      email: row.activatedByUser.email,
      avatarUrl: row.activatedByUser.avatarUrl,
    };

    let deactivatedByDto: LabelToggleUserDto | null = null;
    if (row.deactivatedByUser) {
      deactivatedByDto = {
        id: row.deactivatedByUser.id,
        displayName: row.deactivatedByUser.displayName,
        email: row.deactivatedByUser.email,
        avatarUrl: row.deactivatedByUser.avatarUrl,
      };
    }

    return {
      id: row.toggle.id,
      taskId: row.toggle.taskId,
      label: labelDto,
      isActive: row.toggle.isActive,
      activeFrom: row.toggle.activeFrom.toISOString(),
      activeTo: row.toggle.activeTo ? row.toggle.activeTo.toISOString() : null,
      activatedBy: activatedByDto,
      deactivatedBy: deactivatedByDto,
      createdAt: row.toggle.createdAt.toISOString(),
      updatedAt: row.toggle.updatedAt.toISOString(),
    };
  }
}
