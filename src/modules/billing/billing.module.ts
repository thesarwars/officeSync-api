import { Module } from '@nestjs/common';
import { BillingService } from './billing.service';
import { DatabaseModule } from '../../core/db';

/**
 * Billing Module
 * Handles subscription and billing logic
 */
@Module({
  imports: [DatabaseModule],
  providers: [BillingService],
  exports: [BillingService],
})
export class BillingModule {}
