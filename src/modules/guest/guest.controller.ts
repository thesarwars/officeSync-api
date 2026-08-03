import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiQuery, ApiParam } from '@nestjs/swagger';

import { CurrentTenant, Roles } from '../../common/decorators';
import { RolesGuard } from '../../common/guards/roles.guard';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';
import { GuestAccessService } from './guest-access.service';
import { GuestListItemDto } from './dto/guest.dto';

/**
 * Guest admin directory (EPIC-02, STORY-016) — list the workspace's guests and
 * their project grants, and revoke access. Managing guests is an admin/owner/
 * manager action; the global GuestScopeGuard also keeps guests themselves out.
 */
@ApiTags('Guests')
@ApiBearerAuth()
@Controller('guests')
@UseGuards(RolesGuard)
// The restrictive default every route in this controller inherits. `RolesGuard` reads
// handler metadata first and falls back to the class, so a route added here without its own
// `@Roles` is admin-shaped rather than open — only widen it deliberately, per route.
@Roles('owner', 'admin', 'manager')
export class GuestController {
  constructor(
    private readonly guestAccess: GuestAccessService,
    private readonly workspaceMemberService: WorkspaceMemberService,
  ) {}

  @Get()
  // Widened over the class default: a `member` may **view** the workspace's guests, the same
  // way they may view the member list (`GET /members` carries no role guard at all). Reading
  // who has been let into the workspace is not an administrative act, and denying it made the
  // Guests tab render a load failure to every ordinary member.
  //
  // `guest` is deliberately still excluded: a guest enumerating the workspace's other guests
  // is a disclosure across the project scopes EPIC-02 exists to keep separate. Every mutating
  // route below keeps the admin-shaped class default.
  @Roles('owner', 'admin', 'manager', 'member')
  @ApiOperation({ summary: 'List guests', description: 'List the workspace guests, optionally scoped to one project.' })
  @ApiQuery({ name: 'projectId', required: false, description: 'Only guests with access to this project' })
  @ApiResponse({ status: 200, type: [GuestListItemDto] })
  async list(@CurrentTenant() tenantId: string, @Query('projectId') projectId?: string): Promise<GuestListItemDto[]> {
    const rows = await this.guestAccess.listGuestsForTenant(tenantId, projectId);

    // Collapse the per-grant rows into one entry per guest with their projects.
    const byUser = new Map<string, GuestListItemDto>();
    for (const row of rows) {
      let guest = byUser.get(row.userId);
      if (!guest) {
        guest = { userId: row.userId, email: row.email, displayName: row.displayName, projects: [] };
        byUser.set(row.userId, guest);
      }
      guest.projects.push({ projectId: row.projectId, projectName: row.projectName, grantedAt: row.grantedAt });
    }
    return [...byUser.values()];
  }

  @Delete(':userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Revoke a guest',
    description: 'Revoke a guest from the workspace, or from a single project with ?projectId=.',
  })
  @ApiParam({ name: 'userId', description: 'The guest user id' })
  @ApiQuery({ name: 'projectId', required: false, description: 'Revoke only this project; omit to revoke all' })
  @ApiResponse({ status: 204, description: 'Revoked' })
  async revoke(
    @CurrentTenant() tenantId: string,
    @Param('userId') userId: string,
    @Query('projectId') projectId?: string,
  ): Promise<void> {
    if (projectId) {
      await this.guestAccess.revoke(tenantId, userId, projectId);
      return;
    }
    // Full revoke: drop every project grant AND the guest membership, so the guest
    // can no longer sign in to (or linger as an active member of) this workspace.
    const grants = await this.guestAccess.listProjectIds(userId, tenantId);
    for (const pid of grants) {
      await this.guestAccess.revoke(tenantId, userId, pid);
    }
    await this.workspaceMemberService.removeMember(tenantId, userId);
  }
}
