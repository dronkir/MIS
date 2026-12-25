import { watchConnection } from './connection';
import type { MiniMisApi } from './contract';
import { httpApi } from './http/httpApi';
import { withDemoNetwork } from './mock/demoNetwork';
import { mockApi } from './mock/mockApi';

/**
 * Источник данных выбирается при сборке. По умолчанию — демо в памяти браузера.
 * `VITE_DATA=api` (pnpm --filter @minimis/web dev:api) — настоящий сервер: работают блоки,
 * перечисленные в http/httpApi.ts, остальные отвечают «не подключён».
 */
export const DATA_SOURCE: 'demo' | 'api' = import.meta.env.VITE_DATA === 'api' ? 'api' : 'demo';

export const api: MiniMisApi = watchConnection(DATA_SOURCE === 'api' ? httpApi : withDemoNetwork(mockApi));
