import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ENV, Env } from './config/env';
import { DatabaseService } from './db/database.service';

export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: process.env.NODE_ENV === 'test' ? ['error', 'warn'] : undefined });
  const env = app.get<Env>(ENV);
  app.useBodyParser('json', { limit: '1mb' });
  if (env.TRUST_PROXY) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: env.corsOrigins, credentials: true, maxAge: 600 });
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();
  await app.get(DatabaseService).assertSafeRole();
  return app;
}
