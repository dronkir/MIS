import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('МиниМис API')
    .setDescription('Единый API ядра: веб-клиент персонала, терминал, мобильное приложение (НФ-11)')
    .setVersion('1')
    .addCookieAuth('mm_session')
    .build();
  return SwaggerModule.createDocument(app, config);
}
