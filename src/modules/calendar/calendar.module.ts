import { Module, forwardRef } from '@nestjs/common';
import { CalendarController } from './calendar.controller';
import { CalendarService } from './calendar.service';
import { DatabaseModule } from '../../core/db';
import { IntegrationModule } from '../integration/integration.module';
import { TokenModule } from '../token/token.module';

/**
 * Calendar Module
 * Handles Microsoft Outlook calendar operations via Graph API
 *
 * Dependencies:
 * - DatabaseModule: For database access
 * - IntegrationModule: For Graph API access tokens
 */
@Module({
  imports: [DatabaseModule, forwardRef(() => IntegrationModule), TokenModule],
  controllers: [CalendarController],
  providers: [CalendarService],
  exports: [CalendarService],
})
export class CalendarModule {}
