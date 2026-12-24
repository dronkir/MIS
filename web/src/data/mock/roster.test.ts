import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cycleDates, hoursText, rosterTotals, rosterWarnings, shiftMonth } from '../../domain/roster';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import { clinicIso } from '../../domain/time';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi, RosterChange } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode) => void;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, userId: role === 'manager' ? 'u-gromova' : undefined, permissions: ROLE_PERMISSIONS[role] });
  as('manager');
});

const FEB = '2027-02';
const MAR = '2027-03';
const work = (from: number, to: number, roomId?: string) => ({ kind: 'work' as const, shifts: [{ from: from * 60, to: to * 60, roomId }] });
const change = (p: Partial<RosterChange>) => api.changeRoster({ month: FEB, employeeId: 'd-orlova', dates: ['2027-02-17'], cell: null, ...p });
const row = async (month: string, id: string) => (await api.roster(month)).rows.find((r) => r.employeeId === id)!;
const book = (date: string, h: number, roomId = 'r1') =>
  api.createAppointment({ patientId: 'p-smirnova', roomId, start: clinicIso(date, h * 60), durationMin: 30, serviceIds: ['s-control'], title: 'Осмотр', source: 'Звонок' });
const approveMarch = async () => api.approveRoster(MAR, (await api.roster(MAR)).period.version);

describe('Права', () => {
  it.each(['admin', 'doctor'] as const)('%s не видит и не меняет график', async (role) => {
    as(role);
    const denied = { code: 'PERMISSION_DENIED' };
    await expect(api.roster(FEB)).rejects.toMatchObject(denied);
    await expect(change({ reason: 'Болезнь' })).rejects.toMatchObject(denied);
    await expect(api.approveRoster(MAR, 1)).rejects.toMatchObject(denied);
  });
});

describe('Ассистент', () => {
  it('составляет черновик, но не утверждает и не меняет табель', async () => {
    as('assistant');
    await change({ month: MAR, dates: ['2027-03-16'], cell: work(9, 15, 'r1') });
    expect((await row(MAR, 'd-orlova')).days['2027-03-16']).toBeDefined();
    const denied = { code: 'PERMISSION_DENIED' };
    await expect(approveMarch()).rejects.toMatchObject(denied);
    await expect(change({ cell: { kind: 'sick' }, reason: 'Болезнь' })).rejects.toMatchObject(denied);
  });

  it('видит утверждённый месяц без причин изменений', async () => {
    expect((await api.roster(FEB)).corrections.length).toBeGreaterThan(0);
    as('assistant');
    const view = await api.roster(FEB);
    expect(view.rows.length).toBeGreaterThan(0);
    expect(view.corrections).toEqual([]);
  });
});

describe('Черновик графика', () => {
  it('меняется без причины, не попадает в журнал изменений и не открывает запись', async () => {
    await change({ month: MAR, dates: ['2027-03-16'], cell: work(9, 15, 'r1') });
    expect((await api.roster(MAR)).corrections).toEqual([]);
    expect((await api.day('2027-03-16')).shifts).toEqual([]);
    await expect(book('2027-03-16', 10)).rejects.toMatchObject({ code: 'NO_SHIFT' });
  });

  it('после утверждения становится табелем и открывает запись', async () => {
    await approveMarch();
    const { period, rows } = await api.roster(MAR);
    expect(period).toMatchObject({ status: 'approved', approvedBy: 'manager' });
    expect(rows.every((r) => JSON.stringify(r.plan) === JSON.stringify(r.days))).toBe(true);
    await expect(book('2027-03-02', 10)).resolves.toMatchObject({ doctorId: 'd-orlova' });
    await expect(approveMarch()).rejects.toMatchObject({ code: 'ALREADY_APPROVED' });
  });

  it('нельзя утвердить пустой месяц и то, что изменилось после просмотра', async () => {
    await expect(api.approveRoster('2027-05', 0)).rejects.toMatchObject({ code: 'VALIDATION' });
    const { version } = (await api.roster(MAR)).period;
    await change({ month: MAR, dates: ['2027-03-16'], cell: work(9, 15, 'r1') });
    await expect(api.approveRoster(MAR, version)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('два врача не попадают в один кабинет, а если занят хоть один день, не меняется ни один', async () => {
    await expect(change({ month: MAR, employeeId: 'd-belov', dates: ['2027-03-20', '2027-03-10'], cell: work(14, 20, 'r1') })).rejects.toMatchObject({ code: 'ROOM_TAKEN' });
    expect((await row(MAR, 'd-belov')).days['2027-03-20']).toBeUndefined();
  });

  it('после смены должности те же часы можно поставить заново и утвердить месяц', async () => {
    const lapina = (await api.staff()).employees.find((e) => e.id === 'e-lapina')!;
    await api.updateEmployee('e-lapina', { ...lapina, position: 'admin', jobTitle: undefined });
    await expect(approveMarch()).rejects.toMatchObject({ code: 'POSITION_CHANGED' });
    const dates = Object.keys((await row(MAR, 'e-lapina')).days);
    await change({ month: MAR, employeeId: 'e-lapina', dates, cell: work(9, 15) });
    await approveMarch();
  });

  it('проверяет время, кабинет врача и месяц', async () => {
    const bad = { code: 'VALIDATION' };
    await expect(change({ month: MAR, cell: work(9, 15, 'r1') })).rejects.toMatchObject(bad);
    const march = { month: MAR, dates: ['2027-03-20'] };
    await expect(change({ ...march, cell: work(9, 15) })).rejects.toMatchObject(bad);
    await expect(change({ ...march, cell: work(8, 15, 'r1') })).rejects.toMatchObject(bad);
    await expect(change({ ...march, cell: work(15, 9, 'r1') })).rejects.toMatchObject(bad);
    await expect(change({ ...march, cell: { kind: 'work', shifts: [...work(9, 15, 'r1').shifts, ...work(14, 20, 'r1').shifts] } })).rejects.toMatchObject(bad);
    await expect(change({ ...march, cell: { kind: 'no_show' } })).rejects.toMatchObject(bad);
  });
});

describe('Табель', () => {
  it('без причины не меняется; «Другое» требует пояснения', async () => {
    const required = { code: 'REASON_REQUIRED' };
    await expect(change({})).rejects.toMatchObject(required);
    await expect(change({ reason: 'просто так' })).rejects.toMatchObject(required);
    await expect(change({ reason: 'Другое', comment: ' ' })).rejects.toMatchObject(required);
    expect((await row(FEB, 'd-orlova')).days['2027-02-17']).toBeDefined();
  });

  it('изменение хранит было, стало, причину и автора, а план остаётся прежним', async () => {
    const before = (await row(FEB, 'e-ivanova')).days['2027-02-17'];
    await change({ employeeId: 'e-ivanova', cell: { kind: 'sick' }, reason: 'Болезнь', comment: 'Больничный лист' });
    const r = await row(FEB, 'e-ivanova');
    expect(r.plan['2027-02-17']).toEqual(before);
    expect(r.days['2027-02-17']).toEqual({ kind: 'sick' });
    expect((await api.roster(FEB)).corrections[0]).toMatchObject({ date: '2027-02-17', before, after: { kind: 'sick' }, reason: 'Болезнь', comment: 'Больничный лист', who: 'manager' });
  });

  it('повторное сохранение того же не создаёт записи', async () => {
    const count = (await api.roster(FEB)).corrections.length;
    await expect(change({ employeeId: 'e-sorokin', dates: ['2027-02-04'], cell: { kind: 'sick' }, reason: 'Болезнь' })).rejects.toMatchObject({ code: 'NO_CHANGES' });
    expect((await api.roster(FEB)).corrections).toHaveLength(count);
  });

  it('снятая смена закрывает запись, а о записанных пациентах предупреждает', async () => {
    await book('2027-02-17', 10);
    const sick = { cell: { kind: 'sick' as const }, reason: 'Болезнь' };
    await expect(change(sick)).rejects.toMatchObject({ code: 'VISITS_AFFECTED', details: { visits: 1 } });
    expect((await api.roster(FEB)).strandedVisits).toEqual([]);

    await change({ ...sick, confirmVisits: true });
    expect((await api.roster(FEB)).strandedVisits).toMatchObject([{ doctorName: 'Орлова Т. А.' }]);
    await expect(book('2027-02-17', 12)).rejects.toMatchObject({ code: 'NO_SHIFT' });
  });

  it('замена врача: заболевшего сняли, коллега встал в его кабинет', async () => {
    await change({ cell: { kind: 'sick' }, reason: 'Болезнь' });
    await change({ employeeId: 'd-novikov', cell: { kind: 'work', shifts: [...work(9, 15, 'r1').shifts, ...work(16, 22, 'r2').shifts] }, reason: 'Замена коллеги' });
    await expect(book('2027-02-17', 10)).resolves.toMatchObject({ doctorId: 'd-novikov' });
  });

  it('новый сотрудник добавляется в утверждённый месяц с причиной, план у него пустой', async () => {
    await api.createEmployee({ lastName: 'Щукина', firstName: 'Юлия', middleName: '', position: 'admin', phone: '+7 900 000-66-01' });
    const { id } = (await api.staff()).employees.find((e) => e.lastName === 'Щукина')!;
    await change({ employeeId: id, cell: work(16, 22), reason: 'Новый сотрудник' });
    expect(rosterTotals(await row(FEB, id), '2027-02-08')).toMatchObject({ planMin: 0, factMin: 360, workedMin: 0 });
  });
});

describe('Увольнение', () => {
  it('снимает будущие смены с причиной, отработанное остаётся', async () => {
    await api.dismissEmployee('e-ivanova', 'По собственному желанию');
    const r = await row(FEB, 'e-ivanova');
    expect(Object.keys(r.days).sort().at(-1)).toBe('2027-02-08');
    expect(r.days['2027-02-08']).toMatchObject({ shifts: [{ from: 540, to: 715 }] });
    expect(Object.keys(r.plan).sort().at(-1)).toBe('2027-02-27');
    expect((await api.roster(FEB)).corrections[0].reason).toBe('Увольнение');
    expect((await api.roster(MAR)).rows.some((x) => x.employeeId === 'e-ivanova')).toBe(false);
    await expect(change({ employeeId: 'e-ivanova', cell: work(9, 15), reason: 'Ошибка в графике' })).rejects.toMatchObject({ code: 'DISMISSED' });
    await change({ employeeId: 'e-ivanova', dates: ['2027-02-05'], cell: work(9, 14), reason: 'Ошибка в графике' });
  });
});

describe('Расчёты', () => {
  it('предупреждает о норме врача, пустых строках и сменах без ассистента', async () => {
    await api.createEmployee({ lastName: 'Щукина', firstName: 'Юлия', middleName: '', position: 'admin', phone: '+7 900 000-66-01' });
    const text = rosterWarnings((await api.roster(MAR)).rows, MAR, '2027-02-08').join('\n');
    expect(text).toContain('Орлова Т. А.: до 36 ч в неделю');
    expect(text).toContain('Нет ни одной смены: Щукина Ю.');
    expect(text).toContain('без ассистента');
    expect(text).toContain('ст. 103');
    expect(rosterWarnings([], MAR, '2027-01-31')).toEqual([]);
  });

  it('месяцы, чередование 2/2 и дробные часы', () => {
    expect([shiftMonth('2027-01', -1), shiftMonth('2026-12', 1)]).toEqual(['2026-12', '2027-01']);
    expect(cycleDates('2027-03-01', '2027-03-07', 2, 2)).toEqual(['2027-03-01', '2027-03-02', '2027-03-05', '2027-03-06']);
    expect([hoursText(390), hoursText(-120)]).toEqual(['6,5', '−2']);
  });
});
