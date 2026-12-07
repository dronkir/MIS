import type { MiniMisApi } from './contract';
import { mockApi } from './mock/mockApi';

/**
 * Точка переключения источника данных. Бэкенд пока отдаёт только /health,
 * поэтому все экраны работают на демо-данных. Когда эндпоинт появится в OpenAPI,
 * его метод здесь переводится на `createApiClient('')` из `@minimis/api-client`.
 */
export const api: MiniMisApi = mockApi;

export const DATA_SOURCE: 'demo' | 'api' = 'demo';
