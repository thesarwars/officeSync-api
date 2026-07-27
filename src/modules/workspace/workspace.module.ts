import { forwardRef, Global, Module } from '@nestjs/common';

import { DatabaseModule } from '../../core/db';
import { AuthModule } from '../auth/auth.module';
import { TenantModule } from '../tenant/tenant.module';
import { UserModule } from '../user/user.module';
import { WorkspaceController } from './workspace.controller';
import { WorkspaceMemberService } from './workspace-member.service';
import { WorkspaceService } from './workspace.service';

/**
 * Workspace Module
 *
 * Owns `workspace_members`. Global so the cross-cutting `RolesGuard` and other
 * services (auth login resolution, onboarding) can inject `WorkspaceMemberService`
 * without importing this module. The switch endpoint re-issues tokens, so this
 * module imports AuthModule (forwardRef guards against the AuthService ⇄
 * WorkspaceMemberService dependency ordering).
 */
@Global()
@Module({
  imports: [DatabaseModule, forwardRef(() => AuthModule), UserModule, TenantModule],
  controllers: [WorkspaceController],
  providers: [WorkspaceMemberService, WorkspaceService],
  exports: [WorkspaceMemberService],
})
export class WorkspaceModule {}
