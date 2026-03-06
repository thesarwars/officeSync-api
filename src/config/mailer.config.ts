import { MailerOptions } from '@nestjs-modules/mailer';
import { HandlebarsAdapter } from '@nestjs-modules/mailer/dist/adapters/handlebars.adapter';
import { ConfigService } from '@nestjs/config';
import { join } from 'path';

/**
 * Mailer configuration factory
 * Configures email sending with Handlebars templates
 *
 * Supports two modes via EMAIL_MODE:
 * - sandbox: Plain SMTP, no TLS (e.g. Mailtrap testing inbox on port 2525)
 * - production: STARTTLS required (e.g. Mailtrap live sending on port 587)
 */
export const mailerConfig = (config: ConfigService): MailerOptions => {
  const isProduction = config.get<string>('EMAIL_MODE') === 'production';

  return {
    transport: {
      host: config.get<string>('EMAIL_HOST'),
      port: config.get<number>('EMAIL_PORT'),
      secure: false,
      ...(isProduction && {
        requireTLS: true,
        tls: { rejectUnauthorized: true },
      }),
      auth: {
        user: config.get<string>('EMAIL_USERNAME'),
        pass: config.get<string>('EMAIL_PASSWORD'),
      },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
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
  };
};
