import { Global, Module } from '@nestjs/common';

import { DatabaseModule } from '../../core/db';
import { WorkspaceMemberService } from './workspace-member.service';

/**
 * Workspace Module
 *
 * Owns `workspace_members`. Global because the cross-cutting `RolesGuard` (used
 * by many controllers via `@UseGuards(RolesGuard)`) resolves the effective
 * per-workspace role through `WorkspaceMemberService`; making it global avoids
 * importing this module into every feature module.
 */
@Global()
@Module({
  imports: [DatabaseModule],
  providers: [WorkspaceMemberService],
  exports: [WorkspaceMemberService],
})
export class WorkspaceModule {}
