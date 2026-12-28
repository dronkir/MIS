import type { HallDevice } from '../../domain/device';
import type { Permission } from '../../domain/types';
import { ApiError, type DevicesApi } from '../contract';
import { DEMO_NOW } from './fixtures';

interface Deps {
  require: (p: Permission) => void;
  audit: (action: string, details: string) => void;
  nextId: (prefix: string) => string;
  delay: <T>(v: T) => Promise<T>;
}

const CODE_MIN = 10;
const CODE_FAILURES = 10;

/** Устройства в холле. В демо телевизором становится эта же вкладка: откройте экран подключения и введите код. */
export function createDevicesMock({ require, audit, nextId, delay }: Deps) {
  const devices: HallDevice[] = [];
  const codes = new Map<string, { code: string; until: number; failures: number }>();
  /** Каким устройством подключена вкладка. */
  let here: string | undefined;

  const byId = (id: string) => {
    const d = devices.find((x) => x.id === id);
    if (!d) throw new ApiError('NOT_FOUND', 'Устройство не найдено или уже отключено.');
    return d;
  };
  const issue = (id: string) => {
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, '0');
    codes.set(id, { code, until: Date.now() + CODE_MIN * 60_000, failures: 0 });
    return { id, code, validMin: CODE_MIN };
  };
  const current = () => devices.find((d) => d.id === here);

  const api: DevicesApi = {
    async devices() {
      require('staff.manage');
      return delay(structuredClone(devices));
    },
    async createDevice(kind, rawName) {
      require('staff.manage');
      const name = rawName.trim().replace(/\s+/g, ' ');
      if (kind !== 'board') throw new ApiError('VALIDATION', 'Такие устройства пока не подключаются.');
      if (!name || name.length > 60) throw new ApiError('VALIDATION', 'Название: от 1 до 60 знаков.');
      const id = nextId('dev');
      devices.push({ id, kind, name, connected: false, online: false });
      audit('device.create', `добавлено устройство «${name}»`);
      return delay(issue(id));
    },
    async newDeviceCode(id) {
      require('staff.manage');
      const d = byId(id);
      audit('device.code', `выдан код подключения для «${d.name}»`);
      return delay(issue(id));
    },
    async revokeDevice(id) {
      require('staff.manage');
      const d = byId(id);
      devices.splice(devices.indexOf(d), 1);
      codes.delete(id);
      audit('device.revoke', `устройство «${d.name}» отключено`);
      return delay(undefined);
    },
    async thisDevice() {
      const d = current();
      return delay(d ? { kind: d.kind, name: d.name } : null);
    },
    async connectDevice(code) {
      const waiting = [...codes].filter(([, c]) => c.until > Date.now() && c.failures < CODE_FAILURES);
      const found = waiting.find(([, c]) => c.code === code);
      if (!found) {
        for (const [, c] of waiting) c.failures += 1;
        throw new ApiError('WRONG_CODE', 'Код не подошёл или устарел. Проверьте цифры или получите новый код в разделе «Устройства».');
      }
      const d = byId(found[0]);
      codes.delete(d.id);
      Object.assign(d, { connected: true, online: true, connectedAt: DEMO_NOW, lastSeenAt: DEMO_NOW });
      here = d.id;
      audit('device.connect', `устройство «${d.name}» подключено`);
      return delay(undefined);
    },
  };
  return { api, isBoard: () => current()?.kind === 'board' };
}
