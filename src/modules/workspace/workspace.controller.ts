import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';

import { CurrentUser } from '../../common/decorators';
import type { JwtPayload } from '../../common/decorators';
import { WorkspaceService } from './workspace.service';
import { SwitchWorkspaceDto, SwitchWorkspaceResponseDto } from './dto/switch-workspace.dto';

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
  async switch(
    @CurrentUser() currentUser: JwtPayload,
    @Body() dto: SwitchWorkspaceDto,
  ): Promise<SwitchWorkspaceResponseDto> {
    return this.workspaceService.switchWorkspace(currentUser, dto.workspaceId);
  }
}
