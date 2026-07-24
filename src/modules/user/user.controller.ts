import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam, ApiQuery } from '@nestjs/swagger';
import { UserService } from './user.service';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';
import { UpdateUserDto, UpdateUserPreferencesDto, UserResponseDto, UserPreferencesResponseDto } from './dto/user.dto';
import { CurrentTenant, CurrentUser } from '../../common/decorators';
import type { JwtPayload } from '../../common/decorators';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators';

/**
 * User/Member Controller
 * Handles HTTP requests for user/member management
 * Routes follow /members convention as per API spec
 */
@ApiTags('Members')
@ApiBearerAuth()
@Controller('members')
export class UserController {
  constructor(
    private readonly service: UserService,
    private readonly workspaceMemberService: WorkspaceMemberService,
  ) {}

  /**
   * The actor's effective role in the active workspace (workspace_members), not the legacy JWT role.
   * guest/non-member coerce to the least-privileged 'member', which the user service treats as unable
   * to change roles.
   */
  private async resolveActorRole(userId: string, tenantId: string): Promise<'owner' | 'admin' | 'manager' | 'member'> {
    const role = await this.workspaceMemberService.getRole(userId, tenantId);
    return role === 'owner' || role === 'admin' || role === 'manager' ? role : 'member';
  }

  /**
   * Get all members in tenant
   */
  @Get()
  @ApiOperation({
    summary: 'List all members',
    description:
      'Get all members (users) in the current tenant. Use deletedOnly/includeDeleted for archive management (admin-only).',
  })
  @ApiQuery({
    name: 'deletedOnly',
    required: false,
    type: String,
    description: 'If "true", return only archived members (admin-only)',
  })
  @ApiQuery({
    name: 'includeDeleted',
    required: false,
    type: String,
    description: 'If "true", include archived members (admin-only)',
  })
  @ApiResponse({
    status: 200,
    description: 'Members list retrieved successfully',
    type: [UserResponseDto],
  })
  async findAll(
    @CurrentTenant() tenantId: string,
    @Query('deletedOnly') deletedOnly?: string,
    @Query('includeDeleted') includeDeleted?: string,
  ): Promise<UserResponseDto[]> {
    const users = await this.service.findAll(tenantId, {
      deletedOnly: deletedOnly === 'true',
      includeDeleted: includeDeleted === 'true',
    });
    return this.service.transformManyToDtos(users);
  }

  /**
   * Get member by ID
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get member by ID',
    description: 'Retrieve member information by user ID',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiResponse({
    status: 200,
    description: 'Member information retrieved successfully',
    type: UserResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Member not found' })
  async findOne(@Param('id') userId: string, @CurrentTenant() tenantId: string): Promise<UserResponseDto> {
    const user = await this.service.findByIdOrFail(userId, tenantId);
    return this.service.transformToDto(user);
  }

  /**
   * Update member information
   */
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update member',
    description: 'Update member information (role updates require admin/owner)',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiResponse({
    status: 200,
    description: 'Member updated successfully',
    type: UserResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Member not found' })
  async update(
    @Param('id') userId: string,
    @CurrentTenant() tenantId: string,
    @CurrentUser() currentUser: JwtPayload,
    @Body() updateDto: UpdateUserDto,
  ): Promise<UserResponseDto> {
    const actorRole = await this.resolveActorRole(currentUser.id, tenantId);

    // Members can only edit their own profile
    if (actorRole === 'member' && userId !== currentUser.id) {
      throw new ForbiddenException('Members can only edit their own profile');
    }

    const user = await this.service.update(userId, tenantId, updateDto, actorRole);
    return this.service.transformToDto(user);
  }

  /**
   * Delete member (soft delete)
   * Requires admin or owner role
   */
  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete member',
    description: 'Soft delete a member (requires admin or owner role)',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiResponse({ status: 204, description: 'Member deleted successfully' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Member not found' })
  async delete(@Param('id') userId: string, @CurrentTenant() tenantId: string): Promise<void> {
    await this.service.softDelete(userId, tenantId);
  }

  /**
   * Restore archived member
   * Requires admin or owner role
   */
  @Post(':id/restore')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore archived member',
    description: 'Restore a previously archived member (requires admin or owner role)',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiResponse({ status: 200, description: 'Member restored successfully', type: UserResponseDto })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Member not found' })
  @ApiResponse({ status: 409, description: 'Member is already active' })
  async restore(@Param('id') userId: string, @CurrentTenant() tenantId: string): Promise<UserResponseDto> {
    const user = await this.service.restore(userId, tenantId);
    return this.service.transformToDto(user);
  }

  /**
   * Get current user's profile
   */
  @Get('me/profile')
  @ApiOperation({
    summary: 'Get my profile',
    description: 'Get the current authenticated user profile',
  })
  @ApiResponse({
    status: 200,
    description: 'Profile retrieved successfully',
    type: UserResponseDto,
  })
  async getMyProfile(
    @CurrentUser() currentUser: JwtPayload,
    @CurrentTenant() tenantId: string,
  ): Promise<UserResponseDto> {
    const user = await this.service.findByIdOrFail(currentUser.id, tenantId);
    return this.service.transformToDto(user);
  }

  /**
   * Update current user's profile
   */
  @Patch('me/profile')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update my profile',
    description: 'Update the current authenticated user profile',
  })
  @ApiResponse({
    status: 200,
    description: 'Profile updated successfully',
    type: UserResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  async updateMyProfile(
    @CurrentUser() currentUser: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Body() updateDto: UpdateUserDto,
  ): Promise<UserResponseDto> {
    // Users can't change their own role. The role has to be named explicitly to
    // be dropped — a bare rest spread copies it straight through, which let an
    // admin promote themselves to owner.
    const { role: _selfRoleChangeIsNotAllowed, ...profileUpdate } = updateDto;

    const actorRole = await this.resolveActorRole(currentUser.id, tenantId);
    const user = await this.service.update(currentUser.id, tenantId, profileUpdate, actorRole);
    return this.service.transformToDto(user);
  }

  /**
   * Get current user's preferences
   */
  @Get('me/preferences')
  @ApiOperation({
    summary: 'Get my preferences',
    description: 'Get the current authenticated user preferences',
  })
  @ApiResponse({
    status: 200,
    description: 'Preferences retrieved successfully',
    type: UserPreferencesResponseDto,
  })
  async getMyPreferences(
    @CurrentUser() currentUser: JwtPayload,
    @CurrentTenant() tenantId: string,
  ): Promise<UserPreferencesResponseDto> {
    return this.service.getPreferences(currentUser.id, tenantId);
  }

  /**
   * Update current user's preferences
   */
  @Patch('me/preferences')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update my preferences',
    description: 'Update the current authenticated user preferences',
  })
  @ApiResponse({
    status: 200,
    description: 'Preferences updated successfully',
    type: UserPreferencesResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  async updateMyPreferences(
    @CurrentUser() currentUser: JwtPayload,
    @CurrentTenant() tenantId: string,
    @Body() updateDto: UpdateUserPreferencesDto,
  ): Promise<UserPreferencesResponseDto> {
    return this.service.updatePreferences(currentUser.id, tenantId, updateDto);
  }
}
