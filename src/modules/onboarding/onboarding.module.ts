import { Module } from '@nestjs/common';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { DatabaseModule } from '../../core/db';
import { AuthModule } from '../auth/auth.module';
import { TenantModule } from '../tenant/tenant.module';
import { UserModule } from '../user/user.module';
import { TeamModule } from '../team/team.module';
import { InviteModule } from '../invite/invite.module';
import { BillingModule } from '../billing/billing.module';

/**
 * Onboarding Module
 * Handles multi-step onboarding process for new tenants
 */
@Module({
  imports: [DatabaseModule, AuthModule, TenantModule, UserModule, TeamModule, InviteModule, BillingModule],
  controllers: [OnboardingController],
  providers: [OnboardingService],
  exports: [OnboardingService],
})
export class OnboardingModule {}
