import { ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';

import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import type { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { isUniqueViolation } from '../../common/utils/pg-error';
import { BillingService } from '../billing/billing.service';
import { AuthService } from '../auth/auth.service';
import { TenantService } from '../tenant/tenant.service';
import { UserService } from '../user/user.service';
import { WorkspaceMemberService } from './workspace-member.service';
import type { SwitchWorkspaceResponseDto } from './dto/switch-workspace.dto';
import type { CreateWorkspaceDto, WorkspaceListItemDto } from './dto/workspace.dto';

/**
 * WorkspaceService
 * Workspace-level operations (create, list, switch). Membership reads/writes go
 * through WorkspaceMemberService; tenant creation reuses TenantService.
 */
@Injectable()
export class WorkspaceService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly workspaceMemberService: WorkspaceMemberService,
    private readonly tenantService: TenantService,
    private readonly userService: UserService,
    private readonly authService: AuthService,
    private readonly billingService: BillingService,
  ) {}

  /** Every workspace the caller belongs to, with their role and status in each. */
  async listMyWorkspaces(userId: string): Promise<WorkspaceListItemDto[]> {
    const memberships = await this.workspaceMemberService.listForUser(userId);
    return memberships.map((m) => ({
      id: m.tenantId,
      name: m.name,
      icon: null,
      role: m.role,
      status: m.status,
    }));
  }

  /**
   * Create a workspace: insert the tenant (reusing TenantService) and the
   * caller's owner membership in one transaction, then point their last-active
   * at it. A user may own at most one workspace — enforced inside the tx so a
   * concurrent double-create can't slip a second owner through.
   */
  async createWorkspace(userId: string, dto: CreateWorkspaceDto): Promise<WorkspaceListItemDto> {
    try {
      return await this.db.transaction(async (tx) => {
        if ((await this.workspaceMemberService.countOwnerships(userId, tx)) >= 1) {
          throw new ConflictException('You can own only one workspace');
        }

        const tenant = await this.tenantService.create(
          { name: dto.name, companyType: dto.companyType, teamSize: dto.teamSize },
          tx,
        );
        const membership = await this.workspaceMemberService.addMember(tenant.id, userId, 'owner', userId, tx);
        await this.userService.setLastActiveWorkspace(userId, tenant.id, tx);
        // Provision the starting subscription like onboarding does, so a workspace
        // created via this path has a real `subscriptions` row rather than resolving
        // to Free implicitly through the entitlements fallback (EPIC-01 × EPIC-03
        // consistency). Since the trial plan was removed both paths land on Free.
        await this.billingService.createDefaultSubscription(tenant.id, tx);

        return { id: tenant.id, name: tenant.name, icon: null, role: membership.role, status: membership.status };
      });
    } catch (err) {
      // DB-level backstop: a concurrent double-create that slips past the count check trips the
      // one-owner partial unique index (23505). Surface it as the same friendly cap error.
      if (isUniqueViolation(err, 'workspace_members_one_owner_per_user')) {
        throw new ConflictException('You can own only one workspace');
      }
      throw err;
    }
  }

  /**
   * Leave a workspace. A non-owner's membership is soft-removed; an owner cannot
   * leave their own workspace (it closes only with account closure). Throws
   * Forbidden if the caller is not an active member or is the owner.
   */
  async leaveWorkspace(userId: string, workspaceId: string): Promise<void> {
    const membership = await this.workspaceMemberService.assertActiveMember(userId, workspaceId);
    if (membership.role === 'owner') {
      throw new ForbiddenException('An owner cannot leave their own workspace');
    }
    await this.workspaceMemberService.removeMember(workspaceId, userId);
  }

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
