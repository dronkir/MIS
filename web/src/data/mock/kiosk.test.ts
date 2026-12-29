import { beforeEach, expect, it, vi } from 'vitest';
import { HEALTH_QUESTIONS, type HealthAnswers } from '../../domain/healthForm';
import type { KioskApi } from '../../domain/kiosk';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let kiosk: KioskApi;
let lk: Awaited<typeof import('./mockApi')>['mockCabinetApi'];
const visit = async (patientId: string) => (await api.day('2027-02-08')).appointments.find((a) => a.patientId === patientId)!;
const enter = async (phone: string, birthDate: string) => kiosk.checkIn((await kiosk.identify(phone, birthDate))[0].id);
const NEW = ['+7 900 000-00-03', '1994-06-17'] as const;
const DATA = { sex: 'Ж', passport: '45 00 000003', passportIssued: 'ГУ МВД России по г. Москве', address: 'г. Москва, ул. Примерная, д. 3' };
const healthy: HealthAnswers = Object.fromEntries(HEALTH_QUESTIONS.map((q) => [q.id, { value: 'no' }]));

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  kiosk = m.mockKioskApi;
  lk = m.mockCabinetApi;
  m.setMockViewer({ name: 'admin', permissions: ROLE_PERMISSIONS.admin });
});

it('с документами отмечается сразу, документы оформлять не нужно', async () => {
  const needs = await enter('+7 900 000-00-22', '1984-12-24');
  expect(needs).toMatchObject({ already: false, data: [], consent: false, health: false });
  expect((await kiosk.result()).papers).toBe(false);
  expect(await visit('p-krylova')).toMatchObject({ status: 'arrived', arrivedVia: 'kiosk', adminDocsReady: true });
  // На табло визит теперь ждёт приглашения.
  expect((await api.board()).rooms.flatMap((r) => r.next).find((v) => v.start.includes('T13:15'))?.arrived).toBe(true);
});

it('ответы киоска не содержат сведений о пациенте', async () => {
  const visits = await kiosk.identify(...NEW);
  const needs = await kiosk.checkIn(visits[0].id);
  expect(Object.keys(visits[0]).sort()).toEqual(['id', 'start']);
  for (const secret of ['Никитина', 'Мария', 'Жукова', 'Консультация']) expect(JSON.stringify([visits, needs, await kiosk.result()])).not.toContain(secret);
});

it('впервые: «Пришёл» ставится сразу, данные ждут сверки администратора и попадают в карточку после неё', async () => {
  const needs = await enter(...NEW);
  expect(needs.data.sort()).toEqual(['address', 'passport', 'passportIssued', 'sex']);
  expect((await visit('p-nikitina')).status).toBe('arrived');
  await expect(kiosk.submitData(DATA, false)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  await expect(kiosk.submitData({ ...DATA, address: '' }, true)).rejects.toMatchObject({ code: 'VALIDATION' });
  await kiosk.submitData(DATA, true);
  await kiosk.submitHealth({ ...healthy, diabetes: { value: 'yes', detail: '2 типа' } }, true);
  expect((await kiosk.result()).papers).toBe(true);

  const before = await api.patientSummary('p-nikitina');
  expect(before.patient.passport).toBeUndefined();
  expect(before.submission).toMatchObject({ channel: 'kiosk', data: DATA });
  await api.reviewSubmission('p-nikitina', before.submission!.id, ['sex', 'passport', 'passportIssued', 'address']);
  expect((await api.patientSummary('p-nikitina')).patient).toMatchObject(DATA);
});

it('присланное заранее второй раз не спрашивает, но напоминает о паспорте', async () => {
  expect((await enter('+7 900 000-00-02', '1992-09-21')).data).toEqual([]);
  expect((await kiosk.result()).papers).toBe(true);
});

it('поля, которые уже есть в карточке, с киоска не меняются', async () => {
  await enter('+7 900 000-00-02', '1992-09-21');
  await kiosk.submitData({ passport: '99 99 999999', inn: '123456789012' }, true);
  expect((await api.patientSummary('p-lebedev')).submission?.data).toMatchObject({ passport: '45 00 000002', inn: '123456789012' });
});

it('ребёнок: нужны данные представителя, и они уходят на сверку вместе', async () => {
  const phone = '+7 900 555-00-01';
  await lk.sendCode(phone, true);
  await lk.verifyCode(phone, '1234');
  const { id } = await lk.addPerson({ lastName: 'Новый', firstName: 'Пётр', middleName: '', birthDate: '2015-01-01', representative: 'Новая Анна', reminders: false });
  const slot = (await lk.slots({ personId: id, offerId: 'surgeon' })).flatMap((d) => d.slots)[0];
  expect(slot.start).toContain('2027-02-08');
  await lk.book({ personId: id, offerId: 'surgeon', slot });
  const needs = await enter(phone, '2015-01-01');
  expect(needs).toMatchObject({ minor: true });
  expect(needs.data).toContain('repDoc');
  await kiosk.submitData({ ...DATA, repDoc: '45 00 000009' }, true);
  expect((await api.patientSummary(id)).submission?.data.representative).toEqual({ fullName: 'Новая Анна', document: '45 00 000009' });
});

it('повторный подход не ставит отметку второй раз, снятая отметка убирает и след киоска', async () => {
  await enter('+7 900 000-00-22', '1984-12-24');
  const { version } = await visit('p-krylova');
  expect((await enter('+7 900 000-00-22', '1984-12-24')).already).toBe(true);
  expect((await visit('p-krylova')).version).toBe(version);
  await api.setStatus((await visit('p-krylova')).id, 'booked', version);
  expect((await visit('p-krylova')).arrivedVia).toBeUndefined();
});

it('приход в киоске снимает просьбу об отмене, как и отметка администратора', async () => {
  await enter('+7 900 000-00-13', '1983-08-09');
  expect((await visit('p-volkova')).cancelRequestedAt).toBeUndefined();
});

it('чужой пациент и пациент без визита сегодня неотличимы; после пяти ошибок киоск ждёт', async () => {
  expect(await kiosk.identify('+7 900 111-11-11', '1990-01-01')).toEqual([]);
  // Смирнова сегодня уже была, Ковалёв записан не на сегодня.
  for (const [phone, birth] of [['+7 900 000-00-01', '1992-05-14'], ['+7 900 000-77-02', '1985-07-04'], ['+7 900 000-00-22', '1984-12-25'], ['+7 900 111-11-11', '1990-01-01']]) {
    expect(await kiosk.identify(phone, birth)).toEqual([]);
  }
  await expect(kiosk.identify('+7 900 000-00-22', '1984-12-24')).rejects.toMatchObject({ code: 'TOO_MANY' });
});

it('визит, который киоск не предлагал, отметить нельзя', async () => {
  const a = await visit('p-popova');
  await expect(kiosk.checkIn(a.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await enter('+7 900 000-00-22', '1984-12-24');
  await kiosk.finish();
  await expect(kiosk.submitData(DATA, true)).rejects.toMatchObject({ code: 'SESSION' });
});

it('запись к врачу: пациент с карточкой попадает в расписание с источником «Киоск»', async () => {
  expect(await kiosk.bookIdentify('+7 900 000-00-22', '1984-12-24')).toEqual({ known: true, minor: false, consent: false });
  const slot = (await kiosk.bookSlots('therapist')).flatMap((d) => d.slots)[0];
  const { start } = await kiosk.book({ offerId: 'therapist', slot }, false);
  const found = (await api.day(start.slice(0, 10))).appointments.find((a) => a.patientId === 'p-krylova' && a.start === start);
  expect(found).toMatchObject({ source: 'Киоск', createdBy: 'пациент в киоске', doctorId: slot.doctorId });
  // Сеанс закрыт: следующий пациент начинает сначала.
  await expect(kiosk.bookSlots('therapist')).rejects.toMatchObject({ code: 'SESSION' });
});

it('запись впервые: без согласия и имени нельзя, время киоска и сайта общее', async () => {
  expect(await kiosk.bookIdentify('+7 900 555-00-01', '1990-01-01')).toEqual({ known: false, minor: false, consent: true });
  const slot = (await kiosk.bookSlots('surgeon')).flatMap((d) => d.slots)[0];
  await expect(kiosk.book({ offerId: 'surgeon', slot }, true)).rejects.toMatchObject({ code: 'SESSION' });
  const person = { lastName: 'Новый', firstName: 'Иван', middleName: '', reminders: true };
  await expect(kiosk.bookPerson(person, false)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  await kiosk.bookPerson(person, true);
  await kiosk.book({ offerId: 'surgeon', slot }, true);
  await kiosk.bookIdentify('+7 900 555-00-02', '1991-01-01');
  await kiosk.bookPerson({ ...person, lastName: 'Другой' }, true);
  await expect(kiosk.book({ offerId: 'surgeon', slot }, true)).rejects.toMatchObject({ code: 'APPOINTMENT_OVERLAP' });
});

it('больше двух предстоящих визитов с киоска не записать, и это видно сразу', async () => {
  const slots = async () => (await kiosk.bookSlots('therapist')).flatMap((d) => d.slots);
  await kiosk.bookIdentify('+7 900 555-00-01', '1990-01-01');
  await kiosk.bookPerson({ lastName: 'Новый', firstName: 'Иван', middleName: '', reminders: false }, true);
  await kiosk.book({ offerId: 'therapist', slot: (await slots())[0] }, true);
  await kiosk.bookIdentify('+7 900 555-00-01', '1990-01-01');
  await kiosk.book({ offerId: 'therapist', slot: (await slots()).at(-1)! }, true);
  await expect(kiosk.bookIdentify('+7 900 555-00-01', '1990-01-01')).rejects.toMatchObject({ code: 'TOO_MANY_VISITS' });
});

it('поиск визита и запись с теми же данными считаются одной попыткой', async () => {
  for (const day of ['01', '02', '03', '04']) {
    await kiosk.identify('+7 900 111-11-11', `1990-01-${day}`);
    await kiosk.bookIdentify('+7 900 111-11-11', `1990-01-${day}`);
  }
  expect(await kiosk.identify('+7 900 000-00-22', '1984-12-24')).toHaveLength(1);
});
