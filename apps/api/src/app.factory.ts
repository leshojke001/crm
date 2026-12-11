import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { Request, Response } from 'express';
import helmet from 'helmet';
import { absolutePath as swaggerUiPath } from 'swagger-ui-dist';
import { AppModule } from './app.module';
import { ENV, Env } from './config/env';
import { DatabaseService } from './db/database.service';

export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, rawBody: true, logger: process.env.NODE_ENV === 'test' ? ['error', 'warn'] : undefined });
  const env = app.get<Env>(ENV);
  app.useBodyParser('json', { limit: '1mb' });
  // LiqPay posts its callbacks as a form
  app.useBodyParser('urlencoded', { limit: '64kb', extended: false });
  if (env.TRUST_PROXY) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: env.corsOrigins, credentials: true, maxAge: 600 });
  app.setGlobalPrefix('api/v1');
  // Interactive API reference over /api/v1/openapi.json (Swagger UI files are served as they are).
  app.use('/api/docs/swagger-initializer.js', (_req: Request, res: Response) => {
    res.type('application/javascript').send(SWAGGER_INIT);
  });
  app.useStaticAssets(swaggerUiPath(), { prefix: '/api/docs', index: 'index.html', maxAge: '1d' });
  app.enableShutdownHooks();
  await app.get(DatabaseService).assertSafeRole();
  return app;
}

const SWAGGER_INIT = `window.onload = function () {
  window.ui = SwaggerUIBundle({
    url: '/api/v1/openapi.json', dom_id: '#swagger-ui', deepLinking: true, persistAuthorization: true,
    presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset], layout: 'StandaloneLayout',
  });
};
`;
