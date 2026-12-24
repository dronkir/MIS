import type { MiniMisApi } from './contract';
import { httpApi } from './http/httpApi';
import { mockApi } from './mock/mockApi';

/**
 * Источник данных выбирается при сборке. По умолчанию — демо в памяти браузера.
 * `VITE_DATA=api` (pnpm --filter @minimis/web dev:api) — настоящий сервер: работают блоки,
 * перечисленные в http/httpApi.ts, остальные отвечают «не подключён».
 */
export const DATA_SOURCE: 'demo' | 'api' = import.meta.env.VITE_DATA === 'api' ? 'api' : 'demo';

export const api: MiniMisApi = DATA_SOURCE === 'api' ? httpApi : mockApi;
