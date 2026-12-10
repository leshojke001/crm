import { Logger } from '@nestjs/common';
import { createApp } from './app.factory';
import { ENV, Env } from './config/env';

async function bootstrap() {
  const app = await createApp();
  const env = app.get<Env>(ENV);
  await app.listen(env.PORT, '0.0.0.0');
  Logger.log(`API listening on :${env.PORT} (${env.NODE_ENV})`, 'Bootstrap');
}

bootstrap().catch((e) => {
  console.error(e);
  process.exit(1);
});
