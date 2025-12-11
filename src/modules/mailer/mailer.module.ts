import { Module } from '@nestjs/common';
import { MailerModule as NestMailerModule } from '@nestjs-modules/mailer';
import { ConfigService } from '@nestjs/config';
import { mailerConfig } from '../../config/mailer.config';
import { MailerService } from './mailer.service';

/**
 * Mailer Module
 * Handles email sending functionality
 */
@Module({
  imports: [
    NestMailerModule.forRootAsync({
      useFactory: mailerConfig,
      inject: [ConfigService],
    }),
  ],
  providers: [MailerService],
  exports: [MailerService],
})
export class MailerModule {}
