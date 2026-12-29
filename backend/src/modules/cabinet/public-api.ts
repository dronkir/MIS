import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PUBLIC_PREFIX } from './cabinet.controller';

/**
 * CORS только для публичного фасада и только для сайтов из CABINET_ORIGINS (через запятую).
 * API персонала на запросы с чужих страниц не отвечает. Cookie не разрешены: сеанс идёт в заголовке.
 */
export function allowSiteOrigins(app: NestFastifyApplication, origins = process.env.CABINET_ORIGINS ?? ''): void {
  const allowed = new Set(origins.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean));
  app.getHttpAdapter().getInstance().addHook('onRequest', (req, reply, done) => {
    if (!req.url.startsWith(`/${PUBLIC_PREFIX}/`)) return done();
    reply.header('cache-control', 'no-store').header('vary', 'Origin');
    const { origin } = req.headers;
    const ok = origin !== undefined && allowed.has(origin);
    if (ok) reply.header('access-control-allow-origin', origin);
    if (req.method !== 'OPTIONS') return done();
    if (ok) reply.header('access-control-allow-methods', 'GET, POST, PATCH, PUT, DELETE').header('access-control-allow-headers', 'authorization, content-type').header('access-control-max-age', '600');
    void reply.status(204).send();
  });
}
