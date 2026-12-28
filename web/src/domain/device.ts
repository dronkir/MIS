import type { Iso } from './types';

/** Экран в холле, который работает без сотрудника: телевизор с табло или киоск. */
export type DeviceKind = 'board' | 'kiosk';

export interface HallDevice {
  id: string;
  kind: DeviceKind;
  name: string;
  /** Код уже вводили на устройстве. */
  connected: boolean;
  /** Выходило на связь в последние минуты. */
  online: boolean;
  connectedAt?: Iso;
  lastSeenAt?: Iso;
}

/** Код показывается один раз: его вводят на самом устройстве. */
export interface ConnectCode {
  id: string;
  code: string;
  validMin: number;
}

export type ThisDevice = Pick<HallDevice, 'kind' | 'name'>;

export const DEVICE_KIND_LABEL: Record<DeviceKind, string> = { board: 'Табло', kiosk: 'Киоск' };
/** Этот адрес открывают на телевизоре. */
export const DEVICE_PATH = '/device';
/** «042917» → «042 917»: так код проще перенести на экран телевизора. */
export const spacedCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
