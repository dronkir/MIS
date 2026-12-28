/**
 * Единственный способ клиентов (web, kiosk, mobile) ходить в API.
 * Типы генерируются из OpenAPI бэкенда: `pnpm --filter @minimis/api-client generate`.
 * Ручные fetch-вызовы в клиентах запрещены (см. ADR-0003).
 */
import createClient from 'openapi-fetch';
import type { components, paths } from './schema';

export type { components, paths };

export function createApiClient(baseUrl: string, credentials: RequestCredentials = 'include') {
  return createClient<paths>({ baseUrl, credentials });
}
