import 'reflect-metadata';
import { type NestApplicationOptions, RequestMethod, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { ProblemFilter, validationException } from './common/errors';
import { PUBLIC_PREFIX } from './modules/cabinet/cabinet.controller';
import { allowSiteOrigins } from './modules/cabinet/public-api';

/** Одинаковая настройка для сервера, сборки OpenAPI и тестов. */
export async function createApp(options: NestApplicationOptions = {}): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ trustProxy: true }), options);
  app.setGlobalPrefix('api/v1', { exclude: [{ path: `${PUBLIC_PREFIX}/*path`, method: RequestMethod.ALL }] });
  allowSiteOrigins(app);
  app.useGlobalFilters(new ProblemFilter());
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, exceptionFactory: validationException }));
  return app;
}
