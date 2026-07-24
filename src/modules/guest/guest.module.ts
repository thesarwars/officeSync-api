import { Global, Module } from '@nestjs/common';

import { DatabaseModule } from '../../core/db';
import { GuestAccessService } from './guest-access.service';
import { GuestScopeResolver } from './guest-scope-resolver.service';

/**
 * Guest Module (EPIC-02)
 *
 * Owns `guest_project_access` (and, from STORY-014, `guest_auth_tokens`). Global
 * so the cross-cutting guest scope guard (STORY-015) and the invite/auth
 * provisioning paths can inject `GuestAccessService` without importing this
 * module. Guest auth routes and the entitlement seam are added by later stories.
 */
@Global()
@Module({
  imports: [DatabaseModule],
  providers: [GuestAccessService, GuestScopeResolver],
  exports: [GuestAccessService, GuestScopeResolver],
})
export class GuestModule {}
