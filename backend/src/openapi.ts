import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { buildOpenApi } from './swagger';

/** Печатает OpenAPI в stdout. CI сверяет его с packages/api-client/openapi.json. */
async function main(): Promise<void> {
  const app = await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.init();
  process.stdout.write(JSON.stringify(buildOpenApi(app), null, 2) + '\n');
  await app.close();
}

void main();
