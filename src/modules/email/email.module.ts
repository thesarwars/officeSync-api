import { Module, forwardRef } from '@nestjs/common';
import { EmailController } from './email.controller';
import { EmailService } from './email.service';
import { DatabaseModule } from '../../core/db';
import { IntegrationModule } from '../integration/integration.module';
import { TokenModule } from '../token/token.module';
import { ReminderModule } from '../reminder/reminder.module';
import { FileModule } from '../file/file.module';

/**
 * Email Module
 * Handles Microsoft Outlook email operations via Graph API
 *
 * Dependencies:
 * - DatabaseModule: For storing email links to projects/tasks
 * - IntegrationModule: For Graph API access tokens
 */
@Module({
  imports: [DatabaseModule, forwardRef(() => IntegrationModule), TokenModule, ReminderModule, FileModule],
  controllers: [EmailController],
  providers: [EmailService],
  exports: [EmailService],
})
export class EmailModule {}
