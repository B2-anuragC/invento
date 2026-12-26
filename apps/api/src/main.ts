import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { apiDocsEnabled, corsOriginPolicy, securityHeaders } from './common/http-security.js';
import { ResponseInterceptor } from './common/interceptors/response.interceptor.js';
import { globalValidationPipe } from './common/pipes/validation.pipe.js';

async function bootstrap() {
  const app = await NestFactory.create<import('@nestjs/platform-express').NestExpressApplication>(AppModule, new ExpressAdapter());
  const configService = app.get(ConfigService);
  const apiPrefix = configService.get<string>('APP_API_PREFIX', 'api');
  const appPort = configService.get<number>('PORT', 3000);

  // Render runs one proxy in front of the app: trust it so req.ip is the caller's address (used by sign-in limits).
  app.set('trust proxy', 1);
  // Sign-in and sign-up need no account, so their bodies stay small; photos and attachments
  // travel as base64 JSON to the signed-in routes, which keep the larger limit.
  app.useBodyParser('json', { limit: '20kb', type: (req) => /^\/[^/]+\/auth\//.test(req.url ?? '') && /json/.test(String(req.headers['content-type'] ?? '')) });
  app.useBodyParser('json', { limit: '16mb' });
  app.setGlobalPrefix(apiPrefix);
  app.useGlobalPipes(globalValidationPipe);
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());
  const docsEnabled = apiDocsEnabled();
  app.use(securityHeaders(docsEnabled));
  app.enableCors({ origin: corsOriginPolicy() });
  app.enableShutdownHooks();

  if (docsEnabled) {
    const config = new DocumentBuilder()
        .setTitle('Invento API')
        .setDescription('API foundation for the Invento inventory management platform.')
        .setVersion('1.0.0')
        .addBearerAuth()
        .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document);
  }

  await app.listen(appPort);
  console.log(`Application is running on: ${await app.getUrl()}`);
}

await bootstrap();
