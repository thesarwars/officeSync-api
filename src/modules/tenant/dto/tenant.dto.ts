import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, IsEnum, IsBoolean, IsArray, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Tenant status enum
 */
export enum TenantStatus {
  ONBOARDING = 'onboarding',
  TRIAL = 'trial',
  ACTIVE = 'active',
  CANCELLED = 'cancelled',
  SUSPENDED = 'suspended',
}

/**
 * Status/Stage definition for projects and tasks
 */
export class StatusDefinition {
  @ApiProperty({ description: 'Unique identifier for the status' })
  @IsString()
  id: string;

  @ApiProperty({ description: 'Display name of the status' })
  @IsString()
  name: string;

  @ApiProperty({ description: 'Color code for the status (hex)' })
  @IsString()
  color: string;

  @ApiProperty({ description: 'Display order of the status' })
  @IsString()
  order: number;
}

/**
 * DTO for updating tenant information
 */
export class UpdateTenantDto {
  @ApiPropertyOptional({ description: 'Organization/company name' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ description: 'Type of company/organization' })
  @IsOptional()
  @IsString()
  companyType?: string;

  @ApiPropertyOptional({ description: 'Team size category' })
  @IsOptional()
  @IsString()
  teamSize?: string;

  @ApiPropertyOptional({
    description: 'Tenant status',
    enum: TenantStatus,
  })
  @IsOptional()
  @IsEnum(TenantStatus)
  status?: TenantStatus;

  @ApiPropertyOptional({ description: 'Whether onboarding is completed' })
  @IsOptional()
  @IsBoolean()
  onboarded?: boolean;
}

/**
 * DTO for updating tenant preferences
 */
export class UpdateTenantPreferencesDto {
  @ApiPropertyOptional({ description: 'Show task IDs in the UI' })
  @IsOptional()
  @IsBoolean()
  showTaskId?: boolean;

  @ApiPropertyOptional({
    description: 'Default project statuses (kanban stages)',
    type: [StatusDefinition],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StatusDefinition)
  defaultProjectStatuses?: StatusDefinition[];

  @ApiPropertyOptional({
    description: 'Default task statuses',
    type: [StatusDefinition],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StatusDefinition)
  defaultTaskStatuses?: StatusDefinition[];
}

/**
 * Response DTO for tenant data
 */
export class TenantResponseDto {
  @ApiProperty({ description: 'Tenant UUID' })
  id: string;

  @ApiProperty({ description: 'Organization/company name' })
  name: string;

  @ApiPropertyOptional({ description: 'Type of company/organization' })
  companyType?: string | null;

  @ApiPropertyOptional({ description: 'Team size category' })
  teamSize?: string | null;

  @ApiProperty({ description: 'Tenant status', enum: TenantStatus })
  status: 'onboarding' | 'trial' | 'active' | 'cancelled' | 'suspended';

  @ApiPropertyOptional({ description: 'Trial start date' })
  trialStartedAt?: Date | null;

  @ApiPropertyOptional({ description: 'Trial end date' })
  trialEndsAt?: Date | null;

  @ApiPropertyOptional({ description: 'Billing plan ID' })
  billingPlanId?: string | null;

  @ApiProperty({ description: 'Whether onboarding is completed' })
  onboarded: boolean;

  @ApiPropertyOptional({ description: 'Onboarding completion date' })
  onboardedAt?: Date | null;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;
}

/**
 * Response DTO for tenant preferences
 */
export class TenantPreferencesResponseDto {
  @ApiProperty({ description: 'Preference UUID' })
  id: string;

  @ApiProperty({ description: 'Tenant UUID' })
  tenantId: string;

  @ApiProperty({ description: 'Show task IDs in the UI' })
  showTaskId: boolean;

  @ApiPropertyOptional({
    description: 'Default project statuses (kanban stages)',
    type: [StatusDefinition],
  })
  defaultProjectStatuses?: StatusDefinition[] | null;

  @ApiPropertyOptional({
    description: 'Default task statuses',
    type: [StatusDefinition],
  })
  defaultTaskStatuses?: StatusDefinition[] | null;

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: Date;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: Date;
}

/**
 * Combined response DTO with tenant and preferences
 */
export class TenantWithPreferencesResponseDto extends TenantResponseDto {
  @ApiPropertyOptional({
    description: 'Tenant preferences',
    type: TenantPreferencesResponseDto,
  })
  preferences?: TenantPreferencesResponseDto;
}
