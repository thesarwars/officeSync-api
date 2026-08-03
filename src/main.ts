import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { ValidationPipe } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as helmet from 'helmet';
import * as cors from 'cors';

import { AppModule } from './app.module';

async function bootstrap() {
  // rawBody: true — the Stripe webhook (POST /billing/webhook) needs the exact
  // request bytes to verify the `Stripe-Signature` header; Nest stashes them on
  // req.rawBody alongside the normal parsed req.body.
  const app = await NestFactory.create(AppModule, { rawBody: true });

  const config = app.get(ConfigService);

  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();

  app.use(helmet.default());
  app.use(
    cors.default({
      origin: config.get<string>('CORS_ORIGIN', '*'),
    }),
  );

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidUnknownValues: false,
    }),
  );

  // Get port
  const port = config.get<number>('PORT', 3000);

  // Setup Swagger Docs
  const enableSwagger = config.get<boolean>('ENABLE_SWAGGER');
  console.log(`ENABLE_SWAGGER: ${enableSwagger}, type: ${typeof enableSwagger}`);

  if (enableSwagger === true) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle(config.get<string>('APP_NAME', 'OfficeSync API'))
      .setDescription(`${config.get<string>('APP_NAME', 'OfficeSync API')} documentation`)
      .setVersion(config.get<string>('APP_VERSION', '0.1.0'))
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document, {
      customSiteTitle: `${config.get<string>('APP_NAME', 'OfficeSync API')} documentation`,
      customfavIcon: '',
      customCss: `
        .swagger-ui .topbar, .swagger-ui .info .title small.version-stamp { display: none }
      `,
      swaggerOptions: {
        deepLinking: true,
        displayRequestDuration: true,
        // docExpansion: 'none',
        filter: true,
      },
    });
    console.log(`Swagger docs available at http://localhost:${port}/docs`);
  } else {
    console.log('Swagger is disabled');
  }
  await app.listen(port);

  console.log(`${config.get<string>('APP_NAME')} running at http://localhost:${port}`);
  console.log(`Health check available at http://localhost:${port}/healthz`);
  console.log(`API endpoints: http://localhost:${port}/auth, http://localhost:${port}/integrations`);
}

bootstrap().catch((err) => {
  console.error('Error during app bootstrap:', err);
  process.exit(1);
});
