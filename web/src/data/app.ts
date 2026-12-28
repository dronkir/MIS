import type { AppApi } from '../domain/app';
import { withDemoNetwork } from './mock/demoNetwork';
import { mockAppApi } from './mock/mockApi';

/** Приложение пока только в демо: методов подготовки к визиту на сервере ещё нет. */
export const demoAppApi: AppApi = withDemoNetwork(mockAppApi);
