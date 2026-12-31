import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import { provides, slotFilter } from '../../domain/services';
import { accreditationState, type EmployeeInput } from '../../domain/staff';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode) => void;
const DAY = '2027-02-24';
const IMPLANT = 'k-18';

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
  as('operator');
});

const doctorsFor = async (rest: object) => {
  const [d] = await api.freeDays({ from: DAY, to: DAY, durationMin: 60, ...rest });
  return new Set(d.slots.map((x) => x.doctorId));
};
const slotOf = async (doctorId: string) => (await api.freeDays({ from: DAY, to: DAY, durationMin: 60, doctorId }))[0].slots[0];
const book = async (doctorId: string, serviceId: string, otherDoctor?: boolean) => {
  const x = await slotOf(doctorId);
  return api.createAppointment({ patientId: 'p-ershov', roomId: x.roomId, start: x.start, durationMin: 60, serviceIds: [serviceId], title: 'Визит', source: 'Звонок', otherDoctor });
};
const editDoctor = async (id: string, patch: Partial<EmployeeInput>) => {
  as('manager');
  const { id: _, ...e } = (await api.staff()).employees.find((x) => x.id === id)!;
  await api.updateEmployee(id, { ...e, ...patch });
};

describe('Услуги врача и запись', () => {
  it('свободное время только у врачей, которые оказывают услугу, даже внутри одной специализации', async () => {
    expect(await doctorsFor({ serviceIds: [IMPLANT] })).toEqual(new Set(['d-novikov']));
    expect(await doctorsFor({ serviceIds: ['k-14'] })).toEqual(new Set(['d-novikov', 'd-zhukova']));
    expect(await doctorsFor({ serviceIds: [IMPLANT], doctorId: 'd-zhukova' })).toEqual(new Set());
  });

  it('управляющая добавила услугу врачу: оператор сразу может записать', async () => {
    await expect(book('d-zhukova', IMPLANT)).rejects.toMatchObject({ code: 'DOCTOR_SERVICE' });
    const before = (await api.directory()).employees.find((e) => e.id === 'd-zhukova')!.serviceIds!;
    await editDoctor('d-zhukova', { serviceIds: [...before, IMPLANT] });
    expect((await api.staff()).events[0].text).toContain('услуги (добавлено 1)');
    as('operator');
    expect(await doctorsFor({ serviceIds: [IMPLANT] })).toEqual(new Set(['d-novikov', 'd-zhukova']));
    await expect(book('d-zhukova', IMPLANT)).resolves.toMatchObject({ doctorId: 'd-zhukova' });
  });

  it('исключение подтверждает администратор, но не оператор КЦ', async () => {
    await expect(book('d-zhukova', IMPLANT, true)).rejects.toMatchObject({ code: 'DOCTOR_SERVICE' });
    as('admin');
    await expect(book('d-zhukova', IMPLANT)).rejects.toMatchObject({ code: 'DOCTOR_SERVICE' });
    await expect(book('d-zhukova', IMPLANT, true)).resolves.toMatchObject({ doctorId: 'd-zhukova' });
  });

  it('перенос: прежний врач остаётся, даже если услугу у него убрали, к чужому нельзя', async () => {
    const a = await book('d-zhukova', 'k-14');
    await editDoctor('d-zhukova', { serviceIds: ['k-02'] });
    as('operator');
    expect(await doctorsFor({ serviceIds: ['k-14'], movingId: a.id })).toEqual(new Set(['d-novikov', 'd-zhukova']));
    const wrong = await slotOf('d-orlova');
    await expect(api.reschedule(a.id, wrong.roomId, wrong.start, 60, a.version, 'Просьба пациента')).rejects.toMatchObject({ code: 'DOCTOR_SERVICE' });
    const [d] = await api.freeDays({ from: DAY, to: DAY, durationMin: 60, doctorId: 'd-zhukova', movingId: a.id });
    await api.reschedule(a.id, d.slots.at(-1)!.roomId, d.slots.at(-1)!.start, 60, a.version, 'Просьба пациента');
  });

  it('год аккредитации: сохраняется, будущий и слишком ранний не принимаются', async () => {
    await editDoctor('d-orlova', { accreditationYear: 2026 });
    expect((await api.directory()).employees.find((e) => e.id === 'd-orlova')).toMatchObject({ accreditationYear: 2026 });
    for (const accreditationYear of [2015, 2028]) await expect(editDoctor('d-orlova', { accreditationYear })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect([undefined, 2023, 2022, 2021].map((y) => accreditationState(y, '2027-02-08'))).toEqual(['unknown', 'ok', 'ends', 'expired']);
  });
});

it('пока сервер не отдаёт перечень, врача подбирает специализация', async () => {
  const { services, employees } = await api.directory();
  const bare = employees.map(({ serviceIds: _, ...e }) => e);
  const implant = services.find((x) => x.id === IMPLANT)!;
  expect(slotFilter([implant], bare)).toEqual({ specialty: 'хирург' });
  expect(bare.filter((e) => provides(e, implant)).map((e) => e.id)).toEqual(['d-zhukova', 'd-novikov']);
});
