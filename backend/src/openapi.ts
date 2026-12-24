import { createApp } from './create-app';
import { buildOpenApi } from './swagger';

/** Печатает OpenAPI в stdout. CI сверяет его с packages/api-client/openapi.json. */
async function main(): Promise<void> {
  const app = await createApp({ logger: false });
  await app.init();
  process.stdout.write(JSON.stringify(buildOpenApi(app), null, 2) + '\n');
  await app.close();
}

void main();
