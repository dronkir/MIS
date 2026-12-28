import type { KioskApi } from '../domain/kiosk';
import { withDemoNetwork } from './mock/demoNetwork';
import { mockKioskApi } from './mock/mockApi';

/** Киоск пока только в демо: сервера и входа для устройства ещё нет. */
export const kioskApi: KioskApi = withDemoNetwork(mockKioskApi);
