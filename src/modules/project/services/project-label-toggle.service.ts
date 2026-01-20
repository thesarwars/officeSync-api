import { Injectable, Inject, NotFoundException, Logger } from '@nestjs/common';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { projectLabelToggles } from '../../settings/schema/toggles.schema';
import { projectLabels } from '../../settings/schema/settings.schema';
import { projects } from '../schema/project.schema';
import { users } from '../../user/schema/user.schema';
import { ProjectLabelToggleResponseDto, LabelDto, LabelToggleUserDto } from '../dto/label-toggle.dto';

/**
 * Project Label Toggle Service
 * Handles label activation/deactivation for projects with full history tracking
 */
@Injectable()
export class ProjectLabelToggleService {
  private readonly logger = new Logger(ProjectLabelToggleService.name);

  constructor(@Inject(DRIZZLE_CLIENT) private readonly db: Database) {}

  /**
   * Get all currently active labels for a project
   * Returns labels with populated user and label objects
   */
  async getActiveLabels(tenantId: string, projectId: string): Promise<ProjectLabelToggleResponseDto[]> {
    this.logger.log(`Getting active labels for project: ${projectId}`);

    // Verify project exists and belongs to tenant
    await this.verifyProjectBelongsToTenant(tenantId, projectId);

    // Get all active label toggles with joined label and user data
    const activeToggles = await this.db
      .select({
        toggle: projectLabelToggles,
        label: projectLabels,
        activatedByUser: users,
      })
      .from(projectLabelToggles)
      .leftJoin(projectLabels, eq(projectLabelToggles.labelId, projectLabels.id))
      .leftJoin(users, eq(projectLabelToggles.activatedBy, users.id))
      .where(
        and(
          eq(projectLabelToggles.projectId, projectId),
          eq(projectLabelToggles.isActive, true),
          isNull(projectLabelToggles.deletedAt),
          isNull(projectLabels.deletedAt),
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
   * Toggle a label on/off for a project
   * If active: deactivate it
   * If inactive or doesn't exist: activate it
   */
  async toggleLabel(
    tenantId: string,
    projectId: string,
    labelId: string,
    userId: string,
  ): Promise<ProjectLabelToggleResponseDto> {
    this.logger.log(`Toggling label ${labelId} for project: ${projectId}`);

    // Verify project belongs to tenant
    await this.verifyProjectBelongsToTenant(tenantId, projectId);

    // Validate label exists and belongs to tenant
    await this.validateLabelExists(tenantId, labelId);

    // Check if there's an active toggle record
    const [existingToggle] = await this.db
      .select()
      .from(projectLabelToggles)
      .where(
        and(
          eq(projectLabelToggles.projectId, projectId),
          eq(projectLabelToggles.labelId, labelId),
          eq(projectLabelToggles.isActive, true),
          isNull(projectLabelToggles.deletedAt),
        ),
      )
      .limit(1);

    if (existingToggle) {
      // Label is currently active - deactivate it
      const [updatedToggle] = await this.db
        .update(projectLabelToggles)
        .set({
          isActive: false,
          activeTo: new Date(),
          deactivatedBy: userId,
          updatedAt: new Date(),
        })
        .where(eq(projectLabelToggles.id, existingToggle.id))
        .returning();

      this.logger.log(`Deactivated label ${labelId} for project: ${projectId}`);
      return this.getToggleWithRelations(updatedToggle.id);
    } else {
      // Label is not active - activate it
      const [newToggle] = await this.db
        .insert(projectLabelToggles)
        .values({
          projectId,
          labelId,
          isActive: true,
          activeFrom: new Date(),
          activeTo: null,
          activatedBy: userId,
          deactivatedBy: null,
        })
        .returning();

      this.logger.log(`Activated label ${labelId} for project: ${projectId}`);
      return this.getToggleWithRelations(newToggle.id);
    }
  }

  /**
   * Activate multiple labels for a project (used during project creation)
   */
  async activateLabels(tenantId: string, projectId: string, labelIds: string[], userId: string): Promise<void> {
    if (!labelIds || labelIds.length === 0) {
      return;
    }

    this.logger.log(`Activating ${labelIds.length} label(s) for project: ${projectId}`);

    // Validate all labels exist and belong to tenant
    for (const labelId of labelIds) {
      await this.validateLabelExists(tenantId, labelId);
    }

    // Create toggle records for each label
    const toggleValues = labelIds.map((labelId) => ({
      projectId,
      labelId,
      isActive: true,
      activeFrom: new Date(),
      activeTo: null,
      activatedBy: userId,
      deactivatedBy: null,
    }));

    await this.db.insert(projectLabelToggles).values(toggleValues);

    this.logger.log(`Successfully activated ${labelIds.length} label(s) for project: ${projectId}`);
  }

  /**
   * Validate that a label exists and is active (not soft-deleted) in the tenant
   */
  async validateLabelExists(tenantId: string, labelId: string): Promise<void> {
    const [label] = await this.db
      .select()
      .from(projectLabels)
      .where(and(eq(projectLabels.id, labelId), eq(projectLabels.tenantId, tenantId), isNull(projectLabels.deletedAt)))
      .limit(1);

    if (!label) {
      throw new NotFoundException(`Label with ID ${labelId} not found or does not belong to this tenant`);
    }
  }

  /**
   * Verify that a project exists and belongs to the tenant
   */
  private async verifyProjectBelongsToTenant(tenantId: string, projectId: string): Promise<void> {
    const [project] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId), isNull(projects.deletedAt)))
      .limit(1);

    if (!project) {
      throw new NotFoundException(`Project with ID ${projectId} not found or does not belong to this tenant`);
    }
  }

  /**
   * Get a toggle record with all relations populated
   */
  private async getToggleWithRelations(toggleId: string): Promise<ProjectLabelToggleResponseDto> {
    const [result] = await this.db
      .select({
        toggle: projectLabelToggles,
        label: projectLabels,
        activatedByUser: users,
      })
      .from(projectLabelToggles)
      .leftJoin(projectLabels, eq(projectLabelToggles.labelId, projectLabels.id))
      .leftJoin(users, eq(projectLabelToggles.activatedBy, users.id))
      .where(eq(projectLabelToggles.id, toggleId))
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
  private transformToResponseDto(row: any): ProjectLabelToggleResponseDto {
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
      projectId: row.toggle.projectId,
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
