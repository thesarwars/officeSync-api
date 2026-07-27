import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';

import { CurrentUser, GuestReadable } from '../../common/decorators';
import type { JwtPayload } from '../../common/decorators';
import { WorkspaceService } from './workspace.service';
import { SwitchWorkspaceDto, SwitchWorkspaceResponseDto } from './dto/switch-workspace.dto';
import { CreateWorkspaceDto, WorkspaceListItemDto } from './dto/workspace.dto';

/**
 * Workspace Controller
 * Multi-workspace operations. Protected by the global JwtAuthGuard + TenantGuard.
 */
@ApiTags('Workspaces')
@ApiBearerAuth()
@Controller('workspaces')
export class WorkspaceController {
  constructor(private readonly workspaceService: WorkspaceService) {}

  /**
   * List every workspace the caller belongs to.
   */
  @Get()
  @ApiOperation({
    summary: 'List my workspaces',
    description: 'All workspaces the caller belongs to, with their role.',
  })
  @ApiResponse({ status: 200, description: 'Workspaces retrieved', type: [WorkspaceListItemDto] })
  @GuestReadable({ scope: 'self' })
  async list(@CurrentUser() currentUser: JwtPayload): Promise<WorkspaceListItemDto[]> {
    return this.workspaceService.listMyWorkspaces(currentUser.id);
  }

  /**
   * Create a workspace and become its owner (a user may own at most one).
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a workspace',
    description: 'Create a workspace (tenant) and an owner membership for the caller. Max one owned workspace.',
  })
  @ApiResponse({ status: 201, description: 'Workspace created', type: WorkspaceListItemDto })
  @ApiResponse({ status: 409, description: 'You can own only one workspace' })
  async create(@CurrentUser() currentUser: JwtPayload, @Body() dto: CreateWorkspaceDto): Promise<WorkspaceListItemDto> {
    return this.workspaceService.createWorkspace(currentUser.id, dto);
  }

  /**
   * Leave a workspace (non-owners only).
   */
  @Post(':id/leave')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Leave a workspace',
    description: 'Leave a workspace you belong to. An owner cannot leave their own workspace.',
  })
  @ApiResponse({ status: 200, description: 'Left the workspace' })
  @ApiResponse({ status: 403, description: 'Not an active member, or you are the owner' })
  async leave(@CurrentUser() currentUser: JwtPayload, @Param('id') workspaceId: string): Promise<{ message: string }> {
    await this.workspaceService.leaveWorkspace(currentUser.id, workspaceId);
    return { message: 'Left the workspace' };
  }

  /**
   * Switch the active workspace and receive tokens scoped to it.
   */
  @Post('switch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Switch active workspace',
    description: 'Verify membership of the target workspace, record it as last-active, and re-issue scoped tokens.',
  })
  @ApiResponse({ status: 200, description: 'Switched; new scoped tokens issued', type: SwitchWorkspaceResponseDto })
  @ApiResponse({ status: 403, description: 'Not an active member of the target workspace' })
  @GuestReadable({ scope: 'self' })
  async switch(
    @CurrentUser() currentUser: JwtPayload,
    @Body() dto: SwitchWorkspaceDto,
  ): Promise<SwitchWorkspaceResponseDto> {
    return this.workspaceService.switchWorkspace(currentUser, dto.workspaceId);
  }
}
