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
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam, ApiQuery } from '@nestjs/swagger';
import { TeamService } from './team.service';
import {
  CreateTeamDto,
  UpdateTeamDto,
  TeamResponseDto,
  AddTeamMemberDto,
  UpdateTeamMemberDto,
  TeamMemberResponseDto,
  TeamListQueryDto,
} from './dto/team.dto';
import { CurrentTenant, CurrentUser, Roles } from '../../common/decorators';
import type { JwtPayload } from '../../common/decorators';
import { RolesGuard } from '../../common/guards/roles.guard';

/**
 * Team Controller
 * Handles team and team membership management
 */
@ApiTags('Teams')
@ApiBearerAuth()
@Controller('teams')
export class TeamController {
  constructor(private readonly service: TeamService) {}

  @Post()
  @ApiOperation({ summary: 'Create team', description: 'Create a new team' })
  @ApiResponse({ status: 201, description: 'Team created successfully', type: TeamResponseDto })
  @ApiResponse({ status: 409, description: 'Team identifier already exists' })
  async create(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() createDto: CreateTeamDto,
  ): Promise<TeamResponseDto> {
    return this.service.create(tenantId, user.id, createDto);
  }

  @Get()
  @ApiOperation({
    summary: 'List all teams',
    description: 'Get all teams in the tenant. Use deletedOnly/includeDeleted for archive management (admin-only).',
  })
  @ApiQuery({
    name: 'deletedOnly',
    required: false,
    type: String,
    description: 'If "true", return only archived teams (admin-only)',
  })
  @ApiQuery({
    name: 'includeDeleted',
    required: false,
    type: String,
    description: 'If "true", include archived teams (admin-only)',
  })
  @ApiResponse({ status: 200, description: 'Teams retrieved successfully', type: [TeamResponseDto] })
  async findAll(
    @CurrentTenant() tenantId: string,
    @Query('deletedOnly') deletedOnly?: string,
    @Query('includeDeleted') includeDeleted?: string,
  ): Promise<TeamResponseDto[]> {
    return this.service.findAll(tenantId, {
      deletedOnly: deletedOnly === 'true',
      includeDeleted: includeDeleted === 'true',
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get team by ID' })
  @ApiParam({ name: 'id', description: 'Team UUID' })
  @ApiResponse({ status: 200, description: 'Team retrieved successfully', type: TeamResponseDto })
  @ApiResponse({ status: 404, description: 'Team not found' })
  async findOne(@Param('id') teamId: string, @CurrentTenant() tenantId: string): Promise<TeamResponseDto> {
    return this.service.findByIdOrFail(teamId, tenantId);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update team' })
  @ApiParam({ name: 'id', description: 'Team UUID' })
  @ApiResponse({ status: 200, description: 'Team updated successfully', type: TeamResponseDto })
  @ApiResponse({ status: 404, description: 'Team not found' })
  async update(
    @Param('id') teamId: string,
    @CurrentTenant() tenantId: string,
    @Body() updateDto: UpdateTeamDto,
  ): Promise<TeamResponseDto> {
    return this.service.update(teamId, tenantId, updateDto);
  }

  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Archive team', description: 'Soft delete (archive) a team (requires admin/owner)' })
  @ApiParam({ name: 'id', description: 'Team UUID' })
  @ApiResponse({ status: 204, description: 'Team archived successfully' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Team not found' })
  async delete(@Param('id') teamId: string, @CurrentTenant() tenantId: string): Promise<void> {
    await this.service.softDelete(teamId, tenantId);
  }

  @Post(':id/restore')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore archived team',
    description: 'Restore a previously archived team (requires admin/owner)',
  })
  @ApiParam({ name: 'id', description: 'Team UUID' })
  @ApiResponse({ status: 200, description: 'Team restored successfully', type: TeamResponseDto })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Team not found' })
  @ApiResponse({ status: 409, description: 'Team is already active' })
  async restore(@Param('id') teamId: string, @CurrentTenant() tenantId: string): Promise<TeamResponseDto> {
    return this.service.restore(teamId, tenantId);
  }

  @Get(':id/members')
  @ApiOperation({ summary: 'Get team members' })
  @ApiParam({ name: 'id', description: 'Team UUID' })
  @ApiResponse({ status: 200, description: 'Team members retrieved successfully', type: [TeamMemberResponseDto] })
  @ApiResponse({ status: 404, description: 'Team not found' })
  async getMembers(@Param('id') teamId: string, @CurrentTenant() tenantId: string): Promise<TeamMemberResponseDto[]> {
    return this.service.getMembers(teamId, tenantId);
  }

  @Post(':id/members')
  @ApiOperation({ summary: 'Add member to team' })
  @ApiParam({ name: 'id', description: 'Team UUID' })
  @ApiResponse({ status: 201, description: 'Member added successfully', type: TeamMemberResponseDto })
  @ApiResponse({ status: 404, description: 'Team not found' })
  @ApiResponse({ status: 409, description: 'User is already a team member' })
  async addMember(
    @Param('id') teamId: string,
    @CurrentTenant() tenantId: string,
    @Body() addMemberDto: AddTeamMemberDto,
  ): Promise<TeamMemberResponseDto> {
    return this.service.addMember(teamId, tenantId, addMemberDto.userId, addMemberDto.role);
  }

  @Patch(':id/members/:userId')
  @ApiOperation({ summary: 'Update team member role' })
  @ApiParam({ name: 'id', description: 'Team UUID' })
  @ApiParam({ name: 'userId', description: 'User UUID' })
  @ApiResponse({ status: 200, description: 'Member role updated successfully', type: TeamMemberResponseDto })
  @ApiResponse({ status: 404, description: 'Team or member not found' })
  async updateMemberRole(
    @Param('id') teamId: string,
    @Param('userId') userId: string,
    @CurrentTenant() tenantId: string,
    @Body() updateDto: UpdateTeamMemberDto,
  ): Promise<TeamMemberResponseDto> {
    return this.service.updateMemberRole(teamId, tenantId, userId, updateDto.role);
  }

  @Delete(':id/members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove member from team' })
  @ApiParam({ name: 'id', description: 'Team UUID' })
  @ApiParam({ name: 'userId', description: 'User UUID' })
  @ApiResponse({ status: 204, description: 'Member removed successfully' })
  @ApiResponse({ status: 404, description: 'Team not found' })
  async removeMember(
    @Param('id') teamId: string,
    @Param('userId') userId: string,
    @CurrentTenant() tenantId: string,
  ): Promise<void> {
    await this.service.removeMember(teamId, tenantId, userId);
  }
}
