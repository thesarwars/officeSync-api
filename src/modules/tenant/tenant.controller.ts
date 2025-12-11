import { Controller, Get, Patch, Body, UseGuards, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { TenantService } from './tenant.service';
import {
  UpdateTenantDto,
  UpdateTenantPreferencesDto,
  TenantResponseDto,
  TenantPreferencesResponseDto,
} from './dto/tenant.dto';
import { CurrentTenant, SkipTenantGuard } from '../../common/decorators';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators';

/**
 * Tenant Controller
 * Handles HTTP requests for tenant management
 * Tenant context is automatically derived from JWT token
 */
@ApiTags('Tenant')
@ApiBearerAuth()
@Controller('tenant')
export class TenantController {
  constructor(private readonly service: TenantService) {}

  /**
   * Get current tenant information
   */
  @Get()
  @ApiOperation({
    summary: 'Get current tenant',
    description: 'Retrieve information about the current tenant (organization)',
  })
  @ApiResponse({
    status: 200,
    description: 'Tenant information retrieved successfully',
    type: TenantResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Tenant not found' })
  async getCurrent(@CurrentTenant() tenantId: string): Promise<TenantResponseDto> {
    return this.service.get(tenantId);
  }

  /**
   * Update current tenant information
   * Requires admin or owner role
   */
  @Patch()
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update current tenant',
    description: 'Update tenant information (requires admin or owner role)',
  })
  @ApiResponse({
    status: 200,
    description: 'Tenant updated successfully',
    type: TenantResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Tenant not found' })
  async updateCurrent(
    @CurrentTenant() tenantId: string,
    @Body() updateDto: UpdateTenantDto,
  ): Promise<TenantResponseDto> {
    return this.service.update(tenantId, updateDto);
  }

  /**
   * Get tenant preferences
   */
  @Get('preferences')
  @ApiOperation({
    summary: 'Get tenant preferences',
    description: 'Retrieve tenant preferences and settings',
  })
  @ApiResponse({
    status: 200,
    description: 'Tenant preferences retrieved successfully',
    type: TenantPreferencesResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Tenant not found' })
  async getPreferences(@CurrentTenant() tenantId: string): Promise<TenantPreferencesResponseDto> {
    return this.service.getPreferences(tenantId);
  }

  /**
   * Update tenant preferences
   * Requires admin or owner role
   */
  @Patch('preferences')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update tenant preferences',
    description: 'Update tenant preferences and settings (requires admin or owner role)',
  })
  @ApiResponse({
    status: 200,
    description: 'Tenant preferences updated successfully',
    type: TenantPreferencesResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Tenant not found' })
  async updatePreferences(
    @CurrentTenant() tenantId: string,
    @Body() updateDto: UpdateTenantPreferencesDto,
  ): Promise<TenantPreferencesResponseDto> {
    return this.service.updatePreferences(tenantId, updateDto);
  }
}
