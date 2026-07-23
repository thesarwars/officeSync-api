import { Injectable } from '@nestjs/common';

import type { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { AuthService } from '../auth/auth.service';
import { UserService } from '../user/user.service';
import { WorkspaceMemberService } from './workspace-member.service';
import type { SwitchWorkspaceResponseDto } from './dto/switch-workspace.dto';

/**
 * WorkspaceService
 * Workspace-level operations (switching active workspace here; create/list land
 * in STORY-010). Membership reads/writes go through WorkspaceMemberService.
 */
@Injectable()
export class WorkspaceService {
  constructor(
    private readonly workspaceMemberService: WorkspaceMemberService,
    private readonly userService: UserService,
    private readonly authService: AuthService,
  ) {}

  /**
   * Switch the caller's active workspace: verify active membership, record it as
   * last-active, and re-issue tokens scoped to the target workspace + role.
   * Throws Forbidden if the caller is not an active member of the target.
   */
  async switchWorkspace(currentUser: JwtPayload, workspaceId: string): Promise<SwitchWorkspaceResponseDto> {
    const membership = await this.workspaceMemberService.assertActiveMember(currentUser.id, workspaceId);

    await this.userService.setLastActiveWorkspace(currentUser.id, workspaceId);

    const tokens = this.authService.generateTokens(
      {
        id: currentUser.id,
        tenantId: currentUser.tenantId,
        email: currentUser.email,
        displayName: currentUser.displayName,
        role: currentUser.role,
        msUserId: currentUser.msUserId,
      },
      { tenantId: workspaceId, role: membership.role },
    );

    return { ...tokens, activeWorkspace: { tenantId: workspaceId, role: membership.role } };
  }
}
