import { MailerOptions } from '@nestjs-modules/mailer';
import { HandlebarsAdapter } from '@nestjs-modules/mailer/dist/adapters/handlebars.adapter';
import { ConfigService } from '@nestjs/config';
import { join } from 'path';

/**
 * Mailer configuration factory
 * Configures email sending with Handlebars templates
 */
export const mailerConfig = (config: ConfigService): MailerOptions => ({
  transport: {
    host: config.get<string>('EMAIL_HOST'),
    port: config.get<number>('EMAIL_PORT'),
    secure: false, // Mailtrap uses plain SMTP
    auth: {
      user: config.get<string>('EMAIL_USERNAME'),
      pass: config.get<string>('EMAIL_PASSWORD'),
    },
  },
  defaults: {
    from: config.get<string>('EMAIL_FROM'),
  },
  template: {
    dir: join(__dirname, '..', 'templates', 'emails'),
    adapter: new HandlebarsAdapter(),
    options: {
      strict: true,
    },
  },
});
