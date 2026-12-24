import { SwaggerModule } from '@nestjs/swagger';
import { createApp } from './create-app';
import { buildOpenApi } from './swagger';

async function bootstrap(): Promise<void> {
  const app = await createApp();
  if (process.env.NODE_ENV !== 'production') {
    SwaggerModule.setup('api/docs', app, buildOpenApi(app));
  }
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
}

void bootstrap();
