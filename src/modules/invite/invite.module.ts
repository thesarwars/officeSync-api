import { Module, forwardRef } from '@nestjs/common';
import { InviteController } from './invite.controller';
import { InviteService } from './invite.service';
import { DatabaseModule } from '../../core/db';
import { MailerModule } from '../mailer/mailer.module';
import { TenantModule } from '../tenant/tenant.module';
import { TeamModule } from '../team/team.module';
import { AuthModule } from '../auth/auth.module';
import { UserModule } from '../user/user.module';

/**
 * Invite Module
 * Handles invitation management
 */
@Module({
  imports: [
    DatabaseModule,
    MailerModule,
    TenantModule,
    UserModule,
    forwardRef(() => TeamModule),
    forwardRef(() => AuthModule), // Circular dependency with AuthModule
  ],
  controllers: [InviteController],
  providers: [InviteService],
  exports: [InviteService],
})
export class InviteModule {}
