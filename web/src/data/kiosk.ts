import type { KioskApi } from '../domain/kiosk';
import { clinicPhone } from './mock/fixtures';
import { withDemoNetwork } from './mock/demoNetwork';
import { mockKioskApi } from './mock/mockApi';

/** Киоск пока только в демо: сервера и входа для устройства ещё нет. */
export const kioskApi: KioskApi = withDemoNetwork(mockKioskApi);

/** Персонала у киоска нет, поэтому телефон виден всегда, даже без связи: на устройстве он задаётся при настройке. */
export const kioskClinicPhone = clinicPhone;
