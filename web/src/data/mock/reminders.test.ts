import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode) => void;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
  as('manager');
});

describe('Отказ от напоминаний (НПМ-06)', () => {
  it('подпись остаётся, канал выключен; новая подпись возвращает', async () => {
    const card = async () => (await api.patientSummary('p-smirnova')).patient;
    await api.stopReminders('p-smirnova');
    expect((await card()).reminderChannel).toBeNull();
    expect((await card()).documents.find((d) => d.kind === 'reminders_consent')?.signedAt).toBeTruthy();
    await api.markDocument('p-smirnova', 'reminders_consent', 'sign');
    expect((await card()).reminderChannel).toBe('sms');
    as('accountant');
    await expect(api.stopReminders('p-smirnova')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

describe('Настройки напоминаний', () => {
  it('не принимают чужие подстановки, неверный порядок и пустые тихие часы', async () => {
    const s = await api.reminderSettings();
    const change = (code: string, patch: object) => ({ ...s, rules: s.rules.map((r) => (r.code === code ? { ...r, ...patch } : r)) });
    for (const bad of [change('visit_24h', { template: '{диагноз}' }), change('recall', { template: '{дата}' }), change('visit_24h', { value: 2 }), change('visit_2h', { value: 13 }), { ...s, quietTo: s.quietFrom }]) {
      await expect(api.saveReminderSettings(bad)).rejects.toMatchObject({ code: 'VALIDATION' });
    }
    await api.saveReminderSettings(change('visit_24h', { value: 30 }));
    expect((await api.reminderSettings()).rules[0]!.value).toBe(30);
  });
});

it('врач и ассистент список звонков не получают', async () => {
  as('doctor');
  await expect(api.recalls()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
});
