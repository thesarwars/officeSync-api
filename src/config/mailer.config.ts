import { MailerOptions } from '@nestjs-modules/mailer';
import { HandlebarsAdapter } from '@nestjs-modules/mailer/dist/adapters/handlebars.adapter';
import { ConfigService } from '@nestjs/config';
import { join } from 'path';
import { EmailApiTransport } from './email-api.transport';

/**
 * Mailer configuration factory
 * Configures email sending with Handlebars templates
 *
 * Supports two drivers via EMAIL_DRIVER:
 * - smtp: Traditional SMTP transport (sandbox or production mode via EMAIL_MODE)
 * - api: HTTP API transport (works on any cloud provider, bypasses SMTP port blocks)
 */
export const mailerConfig = (config: ConfigService): MailerOptions => {
  const driver = config.get<string>('EMAIL_DRIVER');

  const transport =
    driver === 'api'
      ? new EmailApiTransport({
          apiEndpoint: config.get<string>('EMAIL_API_ENDPOINT')!,
          apiKey: config.get<string>('EMAIL_API_KEY')!,
        })
      : {
          host: config.get<string>('EMAIL_HOST'),
          port: config.get<number>('EMAIL_PORT'),
          secure: false,
          ...(config.get<string>('EMAIL_MODE') === 'production' && {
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
        };

  return {
    transport,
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
