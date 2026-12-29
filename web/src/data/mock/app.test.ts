import { beforeEach, expect, it, vi } from 'vitest';
import type { AppApi } from '../../domain/app';
import type { CabinetApi } from '../../domain/cabinet';
import { questionsFor } from '../../domain/healthForm';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let app: AppApi;
let lk: CabinetApi;
const enter = async (phone: string) => {
  await app.sendCode(phone, true);
  await app.verifyCode(phone, '1234');
};
const nikitina = async () => {
  await enter('+7 900 000-00-03');
  await app.identify('1994-06-17');
};
const DATA = { sex: 'Ж', passport: '45 00 000003', passportIssued: 'ГУВД Москвы', address: 'Москва' };
const healthy = Object.fromEntries(questionsFor('Ж').map((q) => [q.id, { value: 'no' as const }]));

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  app = m.mockAppApi;
  lk = m.mockCabinetApi;
  m.setMockViewer({ name: 'admin', permissions: ROLE_PERMISSIONS.admin });
});

it('запись из приложения приходит со своим источником, сеанс сайта при этом закрыт', async () => {
  await enter('+7 900 555-00-01');
  const { id } = await app.addPerson({ lastName: 'Новый', firstName: 'Иван', middleName: '', birthDate: '1990-01-01', reminders: true });
  expect(await app.prep(id)).toBeNull();
  await expect(app.submitHealth(id, healthy, true)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  const slot = (await app.slots({ personId: id, offerId: 'therapist' }))[0].slots[0];
  const v = await app.book({ personId: id, offerId: 'therapist', slot });
  const day = await api.day(slot.start.slice(0, 10));
  expect(day.appointments.find((a) => a.id === v.id)).toMatchObject({ source: 'Мобильное приложение', createdBy: 'пациент через приложение' });
  expect(await app.prep(id)).toMatchObject({ visitId: v.id, consent: true, health: true, signed: false, sent: false });
  expect(await lk.session()).toEqual({ stage: 'guest' });
});

it('данные из дома: только с согласием, в карточку после сверки, второй раз не спрашиваем', async () => {
  await nikitina();
  await expect(app.changeData('p-nikitina', DATA, false)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  await expect(app.changeData('p-nikitina', { ...DATA, email: 'a@b' }, true)).rejects.toMatchObject({ code: 'VALIDATION' });
  await app.changeData('p-nikitina', DATA, true);
  const card = await api.patientSummary('p-nikitina');
  expect(card.submission).toMatchObject({ channel: 'app', data: { passport: '45 00 000003' } });
  expect(card.patient.passport).toBeUndefined();
  expect(await app.prep('p-nikitina')).toMatchObject({ data: [], sent: true, sex: 'Ж', health: true });
  await app.submitHealth('p-nikitina', healthy, true);
  expect(await app.prep('p-nikitina')).toMatchObject({ health: false });
});

it('чужая карточка закрыта для всех методов приложения', async () => {
  await nikitina();
  for (const call of [app.prep('p-smirnova'), app.profile('p-smirnova'), app.changeData('p-smirnova', DATA, true), app.reminders('p-smirnova'), app.setReminders('p-smirnova', false), app.submitHealth('p-smirnova', healthy, true)]) {
    await expect(call).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
});

it('отказ от напоминаний отзывает согласие, удаление аккаунта закрывает вход, но не карточку', async () => {
  await enter('+7 900 000-00-01');
  await app.identify('1992-05-14');
  const before = (await app.visits('p-smirnova')).length;
  await app.setReminders('p-smirnova', false);
  expect(await app.reminders('p-smirnova')).toBe(false);
  expect((await api.patientSummary('p-smirnova')).patient.documents.some((d) => d.kind === 'reminders_consent')).toBe(false);
  await app.setReminders('p-smirnova', true);
  expect(await app.reminders('p-smirnova')).toBe(true);
  await app.deleteAccess();
  expect(await app.session()).toEqual({ stage: 'guest' });
  await enter('+7 900 000-00-01');
  await app.identify('1992-05-14');
  expect(await app.visits('p-smirnova')).toHaveLength(before);
});

it('мои данные: номера закрыты, правка доступна без визита и ждёт сверки администратора', async () => {
  await nikitina();
  await expect(app.changeData('p-nikitina', { address: 'Москва' }, false)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  await app.changeData('p-nikitina', DATA, true);
  expect(await app.profile('p-nikitina')).toMatchObject({ fields: { passport: '45 •• ••••03', address: 'Москва' }, pending: expect.arrayContaining(['passport', 'address']) });
  const { submission } = await api.patientSummary('p-nikitina');
  await api.reviewSubmission('p-nikitina', submission!.id, ['sex', 'passport', 'passportIssued', 'address']);
  expect(await app.profile('p-nikitina')).toMatchObject({ pending: [], fields: { address: 'Москва' } });

  await app.changeData('p-nikitina', { address: 'Тверь' }, true);
  expect((await api.patientSummary('p-nikitina')).patient.address).toBe('Москва');
  await expect(app.changeData('p-nikitina', { passport: '46 00 000009' }, true)).rejects.toMatchObject({ code: 'VALIDATION', details: { passportIssued: expect.any(String) } });
  await app.changeData('p-nikitina', { passport: '46 00 000009', passportIssued: 'ГУВД Москвы' }, true);
  expect(await app.profile('p-nikitina')).toMatchObject({ fields: { passport: '46 •• ••••09', address: 'Тверь' } });
});
