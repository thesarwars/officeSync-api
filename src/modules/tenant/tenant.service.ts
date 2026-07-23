import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database, DbExecutor, DbTransaction } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { tenants, tenantPreferences, Tenant, TenantPreferences } from './schema/tenant.schema';
import { UpdateTenantDto, UpdateTenantPreferencesDto, TenantStatus } from './dto/tenant.dto';

/**
 * Tenant Service
 * Handles all tenant-related business logic
 * Tenant context is derived from authenticated user's JWT token
 */
@Injectable()
export class TenantService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Get current tenant (from authenticated user context)
   */
  async get(tenantId: string): Promise<Tenant> {
    this.logger.log(`Getting current tenant: ${tenantId}`);

    const [tenant] = await this.db
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, tenantId), isNull(tenants.deletedAt)))
      .limit(1);

    if (!tenant) {
      throw new NotFoundException(`Tenant not found`);
    }

    return tenant;
  }

  /**
   * Update current tenant information
   * Only admins/owners should be able to call this (enforced by guards)
   */
  async update(tenantId: string, updateDto: UpdateTenantDto): Promise<Tenant> {
    this.logger.log(`Updating current tenant: ${tenantId}`);

    // Verify tenant exists
    await this.get(tenantId);

    // Prepare update data
    const updateData: Partial<Tenant> = {
      ...updateDto,
      updatedAt: new Date(),
    };

    // If marking as onboarded, set timestamp
    if (updateDto.onboarded === true) {
      updateData.onboardedAt = new Date();
    }

    const [updatedTenant] = await this.db.update(tenants).set(updateData).where(eq(tenants.id, tenantId)).returning();

    if (!updatedTenant) {
      throw new BadRequestException('Failed to update tenant');
    }

    this.logger.log(`Tenant updated successfully: ${tenantId}`);
    return updatedTenant;
  }

  /**
   * Get tenant preferences (creates default if not exists)
   */
  async getPreferences(tenantId: string): Promise<TenantPreferences> {
    this.logger.log(`Getting preferences for tenant: ${tenantId}`);

    // Verify tenant exists
    await this.get(tenantId);

    const [preferences] = await this.db
      .select()
      .from(tenantPreferences)
      .where(and(eq(tenantPreferences.tenantId, tenantId), isNull(tenantPreferences.deletedAt)))
      .limit(1);

    // Create default preferences if they don't exist
    if (!preferences) {
      return this.createDefaultPreferences(tenantId);
    }

    return preferences;
  }

  /**
   * Mark tenant as onboarded
   */
  async markAsOnboarded(
    tenantId: string,
    status: TenantStatus = TenantStatus.TRIAL,
    tx?: DbTransaction,
  ): Promise<void> {
    this.logger.log(`Marking tenant as onboarded: ${tenantId}`);

    await (tx ?? this.db)
      .update(tenants)
      .set({
        status: status,
        onboarded: true,
        onboardedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(tenants.id, tenantId));

    this.logger.log(`Tenant marked as onboarded: ${tenantId}`);
  }

  /**
   * Create default tenant preferences (public for onboarding)
   */
  async createDefaultPreferences(tenantId: string, tx?: DbTransaction): Promise<TenantPreferences> {
    this.logger.log(`Creating default preferences for tenant: ${tenantId}`);

    const [newPreferences] = await (tx ?? this.db)
      .insert(tenantPreferences)
      .values({
        tenantId,
        showTaskId: true,
        defaultProjectView: 'list',
        defaultTaskView: 'kanban',
      })
      .returning();

    return newPreferences;
  }

  /**
   * Update tenant preferences
   */
  async updatePreferences(tenantId: string, updateDto: UpdateTenantPreferencesDto): Promise<TenantPreferences> {
    this.logger.log(`Updating preferences for tenant: ${tenantId}`);

    // Ensure preferences exist
    const existingPreferences = await this.getPreferences(tenantId);

    const [updatedPreferences] = await this.db
      .update(tenantPreferences)
      .set({
        ...updateDto,
        updatedAt: new Date(),
      })
      .where(eq(tenantPreferences.id, existingPreferences.id))
      .returning();

    if (!updatedPreferences) {
      throw new BadRequestException('Failed to update tenant preferences');
    }

    this.logger.log(`Preferences updated successfully for tenant: ${tenantId}`);
    return updatedPreferences;
  }

  /**
   * Check if tenant is in trial period
   */
  async isInTrial(tenantId: string): Promise<boolean> {
    const tenant = await this.get(tenantId);

    if (tenant.status !== TenantStatus.TRIAL) {
      return false;
    }

    if (!tenant.trialEndsAt) {
      return true; // Trial with no end date
    }

    return new Date() < tenant.trialEndsAt;
  }

  /**
   * Check if tenant has active subscription
   */
  async hasActiveSubscription(tenantId: string): Promise<boolean> {
    const tenant = await this.get(tenantId);
    return tenant.status === TenantStatus.ACTIVE || (await this.isInTrial(tenantId));
  }

  /**
   * Create new tenant (used during onboarding)
   */
  async create(data: { name: string; companyType?: string; teamSize?: string }, tx?: DbTransaction): Promise<Tenant> {
    const executor: DbExecutor = tx ?? this.db;
    this.logger.log(`Creating new tenant: ${data.name}`);

    const [tenant] = await executor
      .insert(tenants)
      .values({
        name: data.name,
        companyType: data.companyType,
        teamSize: data.teamSize,
        status: TenantStatus.ONBOARDING,
        trialStartedAt: new Date(),
        trialEndsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 days
        onboarded: false,
      })
      .returning();

    if (!tenant) {
      throw new BadRequestException('Failed to create tenant');
    }

    this.logger.log(`Tenant created successfully: ${tenant.id}`);
    return tenant;
  }
}
