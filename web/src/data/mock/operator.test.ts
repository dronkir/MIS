import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode, name?: string) => void;
let limited: () => void;
const OPERATOR = 'Мельникова Д. И.';
const denied = { code: 'PERMISSION_DENIED' };
const newPatient = { lastName: 'Тестова', firstName: 'Анна', middleName: '', phone: '+7 900 000-99-01', birthDate: '1990-05-05' };

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role, name = role) => m.setMockViewer({ name, permissions: ROLE_PERMISSIONS[role] });
  limited = () => m.setMockViewer({ name: 'Без карточки', permissions: ['schedule.view', 'appointment.create', 'patient.view'] });
  as('operator', OPERATOR);
});

describe('Оператор КЦ: что может', () => {
  it('создаёт пациента, записывает, переносит и отменяет; в записи видно, кто это сделал', async () => {
    const p = await api.createPatient(newPatient);
    const a = await api.createAppointment({ patientId: p.id, roomId: 'r1', start: '2027-02-10T09:00:00+03:00', durationMin: 30, serviceIds: ['k-01'], title: 'Консультация', source: 'Звонок' });
    expect(a.createdBy).toBe(OPERATOR);

    await api.reschedule(a.id, 'r1', '2027-02-10T10:00:00+03:00', 30, a.version, 'Просьба пациента');
    let [v] = await api.visitsOf(p.id);
    expect(v.reschedules).toMatchObject([{ who: OPERATOR, reason: 'Просьба пациента' }]);

    await expect(api.setStatus(a.id, 'cancelled', v.version)).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.setStatus(a.id, 'cancelled', v.version, 'Болезнь пациента');
    [v] = await api.visitsOf(p.id);
    expect(v).toMatchObject({ status: 'cancelled', cancelledBy: OPERATOR, cancelReason: 'Болезнь пациента' });

    // Отменённый визит второй раз не отменить и не перенести.
    await expect(api.setStatus(a.id, 'cancelled', v.version, 'Другое')).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await expect(api.reschedule(a.id, 'r1', '2027-02-10T11:00:00+03:00', 30, v.version, 'Другое')).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('повторный телефон предупреждает о дубле', async () => {
    await api.createPatient(newPatient);
    await expect(api.createPatient(newPatient)).rejects.toMatchObject({ code: 'POSSIBLE_DUPLICATE', details: { name: 'Тестова А.' } });
  });
});

describe('Оператор КЦ: карточка пациента как у управляющей (решение 29.12)', () => {
  it('видит паспорт, документы, историю, планы и чеки в том же составе, что управляющая', async () => {
    const read = async () => {
      const s = await api.patientSummary('p-sokolov');
      return [s, await api.timeline('p-sokolov'), await api.plansOf('p-sokolov'), await api.receiptsOf('p-sokolov'), await api.visitsOf('p-sokolov')];
    };
    as('manager');
    const manager = await read();
    as('operator', OPERATOR);
    expect(await read()).toEqual(manager);
    expect((manager[0] as Awaited<ReturnType<MiniMisApi['patientSummary']>>).patient.documents.length).toBeGreaterThan(0);
  });

  it('правит данные и маркеры; меняется только переданное', async () => {
    const before = (await api.patientSummary('p-sokolov')).patient;
    await api.updatePatient('p-sokolov', { lastName: 'Соколов-Тестов', phone: '+7 900 000-99-77' });
    await api.setMarkers('p-sokolov', ['vip']);
    expect((await api.patientSummary('p-sokolov')).patient).toEqual({ ...before, lastName: 'Соколов-Тестов', phone: '+7 900 000-99-77', markers: ['vip'] });
  });

  it.each([{ lastName: ' ' }, { firstName: '' }, { phone: '+7 900' }, { birthDate: '2999-01-01' }])('правка не проходит: %j', async (patch) => {
    await expect(api.updatePatient('p-sokolov', patch)).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('представителя можно убрать', async () => {
    await api.updatePatient('p-sokolov', { representative: { fullName: 'Тестов П. П.', document: '45 00 654321' } });
    expect((await api.patientSummary('p-sokolov')).patient.representative).toMatchObject({ fullName: 'Тестов П. П.' });
    await api.updatePatient('p-sokolov', { representative: null });
    expect((await api.patientSummary('p-sokolov')).patient.representative).toBeUndefined();
  });
});

describe('Оператор КЦ: чего не может', () => {
  it('приход, неявка, оплата и отчёты закрыты', async () => {
    const a = await api.appointment('a10');
    await expect(api.setStatus('a10', 'arrived', a.version)).rejects.toMatchObject(denied);
    await expect(api.setStatus('a10', 'no_show', a.version)).rejects.toMatchObject(denied);
    await expect(api.markDocument(a.patientId, 'ids_therapy', 'sign')).rejects.toMatchObject(denied);
    await expect(api.refundable(a.patientId)).rejects.toMatchObject(denied);
    await expect(api.paymentContext('a10')).rejects.toMatchObject(denied);
    await expect(api.toPay()).rejects.toMatchObject(denied);
    await expect(api.finance()).rejects.toMatchObject(denied);
    await expect(api.staff()).rejects.toMatchObject(denied);
    await expect(api.cashShifts()).rejects.toMatchObject(denied);
  });

  it('формула, приём и анкета здоровья не отдаются', async () => {
    const s = await api.patientSummary('p-sokolov');
    expect(s.patient).toMatchObject({ medicalAlerts: [], doctorAlerts: [], healthForm: undefined });
    await expect(api.chartsOf('p-sokolov')).rejects.toMatchObject(denied);
    await expect(api.encounter('a10')).rejects.toMatchObject(denied);
  });
});

describe('Остальные роли не потеряли доступ', () => {
  it('администратор по-прежнему отмечает приход, видит документы и услуги завершённых приёмов', async () => {
    as('admin');
    const a = (await api.day('2027-02-08')).appointments;
    expect(a.filter((x) => x.status === 'completed').some((x) => x.title !== 'Приём')).toBe(true);
    const booked = a.find((x) => x.status === 'booked')!;
    await api.setStatus(booked.id, 'arrived', booked.version);
    expect((await api.patientSummary('p-sokolov')).patient.documents.length).toBeGreaterThan(0);
  });
});

describe('Без права на полную карточку', () => {
  it('ни в одном списке нет медпредупреждений, паспорта и содержания завершённых приёмов', async () => {
    as('admin');
    const all = await api.searchPatients('');
    const withAlert = all.filter((p) => p.markers.includes('medical'));
    expect(withAlert.length).toBeGreaterThan(0);

    limited();
    expect((await api.searchPatients('')).some((p) => p.markers.includes('medical'))).toBe(false);
    for (const { id } of withAlert) {
      const s = await api.patientSummary(id);
      expect(s).toMatchObject({ hasMedicalAlert: false, activePlans: [] });
      expect(s.patient).toMatchObject({ medicalAlerts: [], documents: [], healthForm: undefined, passport: undefined, address: undefined, inn: undefined });
      expect(s.patient.complaints.every((c) => c.status === 'active')).toBe(true);
      for (const v of await api.visitsOf(id)) {
        expect(v).toMatchObject({ hasMedicalAlert: false, missingIds: [] });
        if (['in_chair', 'completed'].includes(v.status)) expect(v).toMatchObject({ title: 'Приём', serviceIds: [] });
      }
    }
    const day = await api.day('2027-02-08');
    expect(day.appointments.filter((a) => a.status === 'completed').every((a) => a.title === 'Приём')).toBe(true);
  });
});
