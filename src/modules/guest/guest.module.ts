import { forwardRef, Global, Module } from '@nestjs/common';

import { DatabaseModule } from '../../core/db';
import { AuthModule } from '../auth/auth.module';
import { MailerModule } from '../mailer/mailer.module';
import { UserModule } from '../user/user.module';
import { GuestAccessService } from './guest-access.service';
import { GuestScopeResolver } from './guest-scope-resolver.service';
import { GuestAuthService } from './guest-auth.service';
import { GuestAuthController } from './guest-auth.controller';
import { GuestController } from './guest.controller';

/**
 * Guest Module (EPIC-02)
 *
 * Owns `guest_project_access` and `guest_auth_tokens`. Global so the
 * cross-cutting guest scope guard (STORY-015) and the invite/websocket
 * provisioning paths can inject GuestAccessService/GuestScopeResolver without
 * importing this module. The passwordless auth (STORY-014) needs AuthService,
 * the mailer, and UserService — `forwardRef(AuthModule)` guards against the
 * import cycle a @Global module can create.
 *
 * The GuestEntitlementPort seam (STORY-016) is now bound in BillingModule
 * (EPIC-03) to the real entitlements-backed adapter; the allow-all default is
 * retired.
 */
@Global()
@Module({
  imports: [DatabaseModule, forwardRef(() => AuthModule), MailerModule, UserModule],
  controllers: [GuestAuthController, GuestController],
  providers: [GuestAccessService, GuestScopeResolver, GuestAuthService],
  exports: [GuestAccessService, GuestScopeResolver],
})
export class GuestModule {}
