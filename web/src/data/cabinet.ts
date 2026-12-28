import type { CabinetApi } from '../domain/cabinet';
import { withDemoNetwork } from './mock/demoNetwork';
import { mockCabinetApi } from './mock/mockApi';

/** Кабинет пациента работает только через публичный фасад. Пока фасада нет, экран живёт на демо-данных. */
export const cabinetApi: CabinetApi = withDemoNetwork(mockCabinetApi);
