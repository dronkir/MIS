import { beforeEach, expect, it, vi } from 'vitest';
import type { CabinetApi } from '../../domain/cabinet';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import { addMinutes } from '../../domain/time';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let lk: CabinetApi;
const SMIRNOVA = '+7 900 000-00-01';
const enter = async (phone: string) => {
  await lk.sendCode(phone, true);
  await lk.verifyCode(phone, '1234');
};
const smirnova = async () => {
  await enter(SMIRNOVA);
  expect(await lk.identify('1992-05-14')).toEqual({ found: true });
  return 'p-smirnova';
};
const newcomer = async (birthDate = '1990-01-01', representative?: string) => {
  await enter('+7 900 555-00-01');
  return (await lk.addPerson({ lastName: 'Новый', firstName: 'Иван', middleName: '', birthDate, representative, reminders: true })).id;
};
const firstSlot = async (personId: string, offerId: string, n = 0) => (await lk.slots({ personId, offerId })).flatMap((d) => d.slots)[n];

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  lk = m.mockCabinetApi;
  m.setMockViewer({ name: 'admin', permissions: ROLE_PERMISSIONS.admin });
});

it('запись с сайта сразу видна в расписании и держит время', async () => {
  const personId = await newcomer();
  const slot = await firstSlot(personId, 'pain');
  const v = await lk.book({ personId, offerId: 'pain', slot, complaint: 'Болит слева' });
  const day = await api.day(slot.start.slice(0, 10));
  expect(day.appointments.find((a) => a.id === v.id)).toMatchObject({ status: 'confirmed', source: 'Сайт', firstVisit: true, createdBy: 'пациент через сайт', activeComplaint: { text: 'Болит слева' } });
  // То же время второму уже не отдать.
  const other = (await lk.addPerson({ lastName: 'Другой', firstName: 'Пётр', middleName: '', birthDate: '1980-01-01', reminders: false })).id;
  await expect(lk.book({ personId: other, offerId: 'pain', slot, complaint: 'Болит' })).rejects.toMatchObject({ code: 'APPOINTMENT_OVERLAP' });
});

it('по одному номеру карточку не открыть и не узнать, что она есть', async () => {
  const known = await lk.sendCode(SMIRNOVA, true);
  const unknown = await lk.sendCode('+7 900 555-00-09', true);
  expect(known).toEqual(unknown);
  await enter(SMIRNOVA);
  expect(await lk.session()).toEqual({ stage: 'phone', phone: SMIRNOVA });
  expect(await lk.identify('1992-05-15')).toEqual({ found: false });
  await expect(lk.visits('p-smirnova')).rejects.toMatchObject({ code: 'NOT_FOUND' });
});

it('подбор кода и даты рождения ограничен', async () => {
  await lk.sendCode(SMIRNOVA, true);
  for (let i = 0; i < 5; i++) await expect(lk.verifyCode(SMIRNOVA, '0000')).rejects.toMatchObject({ code: 'WRONG_CODE' });
  await expect(lk.verifyCode(SMIRNOVA, '1234')).rejects.toMatchObject({ code: 'CODE_EXPIRED' });
  await enter(SMIRNOVA);
  for (let i = 0; i < 5; i++) await lk.identify('1950-01-01');
  await expect(lk.identify('1992-05-14')).rejects.toMatchObject({ code: 'TOO_MANY' });
});

it('без согласия на обработку данных код не отправляется', async () => {
  await expect(lk.sendCode(SMIRNOVA, false)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
});

it('чужой визит не посмотреть, не перенести и не отменить', async () => {
  await smirnova();
  const foreign = (await api.day('2027-02-08')).appointments.find((a) => a.patientId === 'p-lebedev')!;
  await expect(lk.slots({ visitId: foreign.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(lk.requestCancel(foreign.id, foreign.version)).rejects.toMatchObject({ code: 'NOT_FOUND' });
});

it('в ответах кабинета нет кабинета, медицинских сведений и служебных названий', async () => {
  const visits = await lk.visits(await smirnova());
  expect(visits.filter((v) => v.state === 'completed').every((v) => v.title === 'Приём')).toBe(true);
  expect(JSON.stringify(visits)).not.toMatch(/roomId|planId|"r1"|Эндо/);
});

it('перенос остаётся у того же врача, сбрасывает подтверждение и виден персоналу', async () => {
  const personId = await smirnova();
  const v = (await lk.visits(personId)).find((x) => x.canMove)!;
  await lk.requestCancel(v.id, v.version);
  const slot = (await lk.slots({ visitId: v.id })).flatMap((d) => d.slots)[0];
  expect(slot.doctorId).toBe(v.doctorId);
  await expect(lk.move(v.id, slot, v.version)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  await lk.move(v.id, slot, v.version + 1);
  const a = await api.appointment(v.id);
  expect(a).toMatchObject({ start: slot.start, status: 'booked', cancelRequestedAt: undefined });
  expect(a.reschedules?.at(-1)).toMatchObject({ who: 'пациент через сайт', reason: 'Просьба пациента' });
});

it('визит по плану лечения нельзя перенести раньше назначенного врачом дня', async () => {
  const v = (await lk.visits(await smirnova())).find((x) => x.canMove)!;
  expect(v.byPlan).toBe(true);
  expect((await lk.slots({ visitId: v.id })).every((d) => d.date >= v.start.slice(0, 10))).toBe(true);
  await expect(lk.move(v.id, { start: '2027-02-09T09:00:00+03:00', doctorId: v.doctorId }, v.version)).rejects.toMatchObject({ code: 'APPOINTMENT_OVERLAP' });
});

it('подтвердить просим только за сутки до визита', async () => {
  const personId = await newcomer();
  const days = await lk.slots({ personId, offerId: 'therapist' });
  const v = await lk.book({ personId, offerId: 'therapist', slot: days.at(-1)!.slots[0] });
  expect(v).toMatchObject({ state: 'booked', canConfirm: false, canMove: true });
});

it('просьба об отмене держит время до решения администратора, и её можно отозвать', async () => {
  const personId = await smirnova();
  const v = (await lk.visits(personId)).find((x) => x.canCancel)!;
  await lk.requestCancel(v.id, v.version);
  expect(await api.appointment(v.id)).toMatchObject({ status: 'booked', cancelRequestedAt: expect.any(String) });
  await lk.confirm(v.id, v.version + 1);
  expect(await api.appointment(v.id)).toMatchObject({ status: 'confirmed', cancelRequestedAt: undefined });
});

it('меньше чем за 4 часа визит не перенести, но предупредить об отмене можно', async () => {
  await enter('+7 900 000-00-02');
  await lk.identify('1992-09-21');
  const [v] = await lk.visits('p-lebedev');
  expect(v).toMatchObject({ canMove: false, canCancel: true });
  await expect(lk.move(v.id, { start: v.start, doctorId: v.doctorId }, v.version)).rejects.toMatchObject({ code: 'TOO_LATE' });
});

it('время предлагается не раньше чем через 2 часа, ограничено число записей и наложения', async () => {
  const personId = await newcomer();
  const now = (await lk.info()).now;
  const slot = await firstSlot(personId, 'pain');
  expect(Date.parse(slot.start)).toBeGreaterThanOrEqual(Date.parse(addMinutes(now, 120)));
  // Время, которого сервер не предлагал, не принимается.
  await expect(lk.book({ personId, offerId: 'therapist', slot: { start: '2027-02-08T12:30:00+03:00', doctorId: 'd-orlova' } })).rejects.toMatchObject({ code: 'APPOINTMENT_OVERLAP' });
  await lk.book({ personId, offerId: 'therapist', slot: await firstSlot(personId, 'therapist') });
  await lk.book({ personId, offerId: 'surgeon', slot: await firstSlot(personId, 'surgeon', 5) });
  await expect(lk.book({ personId, offerId: 'ortho', slot: await firstSlot(personId, 'ortho') })).rejects.toMatchObject({ code: 'TOO_MANY_VISITS' });
});

it('ребёнка записывают только с представителем, вторую карточку тому же пациенту не заводят', async () => {
  await expect(newcomer('2018-01-01')).rejects.toMatchObject({ code: 'VALIDATION' });
  const child = (await lk.addPerson({ lastName: 'Новый', firstName: 'Иван', middleName: '', birthDate: '2018-01-01', representative: 'Новая Анна', reminders: true })).id;
  expect((await api.patientSummary(child)).patient.representative?.fullName).toBe('Новая Анна');
  expect((await lk.addPerson({ lastName: 'НОВЫЙ', firstName: 'Иван', middleName: '', birthDate: '2018-01-01', representative: 'Новая Анна', reminders: true })).id).toBe(child);
});

it('после выхода записи закрыты', async () => {
  const personId = await smirnova();
  await lk.signOut();
  await expect(lk.visits(personId)).rejects.toMatchObject({ code: 'SIGN_IN' });
});
