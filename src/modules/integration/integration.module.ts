import { Module } from '@nestjs/common';
import { IntegrationController } from './integration.controller';
import { IntegrationService } from './integration.service';
import { DatabaseModule } from '../../core/db';
import { TokenModule } from '../token/token.module';

/**
 * Integration Module
 * Handles Microsoft Graph integrations and webhook management
 */
@Module({
  imports: [DatabaseModule, TokenModule],
  controllers: [IntegrationController],
  providers: [IntegrationService],
  exports: [IntegrationService],
})
export class IntegrationModule {}
