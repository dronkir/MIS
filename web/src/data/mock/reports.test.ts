import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import { REPORTS, reportsFor, type Report, type ReportName } from '../../domain/reports';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi, ReportQuery } from '../contract';

const TODAY = '2027-02-08';
const FEB = { from: '2027-02-01', to: TODAY };
let api: MiniMisApi;
let as: (role: RoleCode, doctorId?: string) => void;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role, doctorId) => m.setMockViewer({ name: role, doctorId, permissions: ROLE_PERMISSIONS[role] });
  as('manager');
});

const get = (name: ReportName, q: Partial<ReportQuery> = {}) => api.report({ name, ...FEB, ...q });
const kpi = (r: Report, label: string) => r.kpis.find((k) => k.label === label)?.value;
const total = (r: Report, section = 0, column = 1) => r.sections[section].total![column];

describe('Доступ к отчётам по ролям (ТЗ, раздел 2)', () => {
  const EXPECTED: Record<RoleCode, ReportName[]> = {
    admin: ['shift', 'debtors'],
    operator: [],
    accountant: [],
    owner: [],
    doctor: ['my-output'],
    // Решение 29.12: ассистент принимает наличные, поэтому видит кассу за смену и должников.
    assistant: ['shift', 'debtors', 'materials'],
    manager: ['revenue', 'plan', 'doctor-kpi', 'load', 'visits', 'shift', 'debtors', 'materials'],
  };

  it.each(Object.keys(EXPECTED) as RoleCode[])('%s видит только свои отчёты, остальные закрывает сервер', async (role) => {
    as(role, role === 'doctor' || role === 'assistant' ? 'd-orlova' : undefined);
    expect(reportsFor((p) => ROLE_PERMISSIONS[role].includes(p)).map((r) => r.name)).toEqual(EXPECTED[role]);
    for (const { name } of REPORTS) {
      if (EXPECTED[role].includes(name)) {
        await expect(get(name)).resolves.toMatchObject({ name });
        await expect(api.exportReport({ name, ...FEB })).resolves.toBeTruthy();
      } else {
        await expect(get(name)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
        await expect(api.exportReport({ name, ...FEB })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      }
    }
  });

  it('администратор видит только текущую смену', async () => {
    const past = (await api.cashShifts())[1].number;
    as('admin');
    expect(await api.cashShifts()).toHaveLength(1);
    await expect(get('shift', { shift: past })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('план выручки меняет только управляющая', async () => {
    for (const role of ['admin', 'doctor', 'assistant'] as const) {
      as(role);
      await expect(api.saveRevenuePlan('2027-02', [])).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      await expect(api.revenuePlan('2027-02')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    }
  });

  it('ассистент получает расход материалов без единой денежной цифры', async () => {
    as('assistant');
    const r = await get('materials');
    expect(r.sections[0].rows.length).toBeGreaterThan(0);
    expect(r.kpis.some((k) => k.kind === 'money') || r.sections.some((s) => s.columns.some((c) => c.kind === 'money'))).toBe(false);
  });

  it('врач видит свою выработку, и она равна его строке в отчёте управляющей', async () => {
    const own = (await get('revenue')).sections[0].rows.find((x) => x[0] === 'Орлова Т. А.')!;
    as('doctor', 'd-orlova');
    expect(kpi(await get('my-output'), 'Выработка')).toBe(own[3]);
    as('doctor', 'd-belov');
    expect(kpi(await get('my-output'), 'Выработка')).not.toBe(own[3]);
  });
});

describe('Цифры сходятся между собой', () => {
  it('выручка одинакова во всех разрезах', async () => {
    const all = kpi(await get('revenue'), 'Выручка');
    expect(all).toBeGreaterThan(0);
    for (const by of ['doctor', 'service', 'direction', 'patient', 'day'] as const) {
      const r = await get('revenue', { by });
      expect(r.sections[0].rows.reduce((n, x) => n + Number(x[3]), 0), by).toBe(all);
      expect(total(r, 0, 3)).toBe(all);
    }
    expect(kpi(await get('plan'), 'Факт')).toBe(all);
  });

  it('у каждого начисления есть врач', async () => {
    const r = await get('revenue', { from: '2027-01-18' });
    expect(r.sections[0].rows.map((x) => x[0])).not.toContain('—');
  });

  it('деньги по чекам = оплаты пациентов в «Финансах» = сумма кассовых смен', async () => {
    const r = await get('revenue', { by: 'method' });
    const fin = (await api.finance()).operations.filter((o) => o.auto).reduce((n, o) => n + o.amountKop, 0);
    expect(total(r, 0, 2)).toBe(fin);
    let shifts = 0;
    for (const s of await api.cashShifts()) if (s.date >= FEB.from) shifts += Number(kpi(await get('shift', { shift: s.number }), 'Принято за смену'));
    expect(shifts).toBe(fin);
  });

  it('после оплаты долга деньги растут, выручка нет', async () => {
    const before = await get('revenue');
    const [visit] = await api.toPay();
    const due = (await api.paymentContext(visit.appointmentId)).lines.reduce((n, l) => n + l.dueKop, 0);
    await api.pay({ appointmentId: visit.appointmentId, expectedDueKop: due, idempotencyKey: 'r1', tenders: [{ kind: 'cash', amountKop: due }] });
    const after = await get('revenue');
    expect(kpi(after, 'Выручка')).toBe(kpi(before, 'Выручка'));
    expect(kpi(after, 'Получено денег по чекам')).toBe(Number(kpi(before, 'Получено денег по чекам')) + due);
  });

  it('Z-отчёт: смены сходятся, в одной расхождение объяснено непробитым чеком', async () => {
    const closed = (await api.cashShifts()).filter((s) => !s.open);
    const diffs: Report[] = [];
    for (const s of closed) {
      const r = await get('shift', { shift: s.number });
      if (kpi(r, 'Расхождение с Z-отчётом') !== 0) diffs.push(r);
    }
    expect(diffs).toHaveLength(1);
    expect(diffs[0].warning).toContain('не пробиты чеки №');
  });

  it('у открытой смены сверки с Z-отчётом ещё нет, это не ноль', async () => {
    expect(kpi(await get('shift'), 'Расхождение с Z-отчётом')).toBeNull();
  });

  it('загрузка: занято не больше смен, время кресел равно времени врачей', async () => {
    const r = await get('load');
    expect(total(r, 0, 3)).toBe(total(r, 1, 3));
    for (const row of r.sections[1].rows) expect(Number(row[3])).toBeLessThanOrEqual(Number(row[2]));
  });

  it('должники сходятся с карточками, день без просрочки не в долге', async () => {
    const list = await api.searchPatients('');
    const r = await get('debtors');
    const row = r.sections[0].rows.find((x) => String(x[0]).startsWith('Ковалёв '))!;
    expect(row.slice(3)).toEqual(['2027-01-28', 11, 120000]);
    expect(list.find((p) => p.id === 'p-kovalev')!.debtKop).toBe(120000);
    expect(r.sections[0].rows.some((x) => String(x[0]).startsWith('Андреева'))).toBe(false);
  });
});

describe('План и факт', () => {
  it('сохранённый план сразу виден в отчёте, без плана — прочерк, а не ноль', async () => {
    const march = { from: '2027-03-01', to: '2027-03-01' };
    expect(kpi(await get('plan', march), 'Выполнено')).toBeNull();
    await api.saveRevenuePlan('2027-03', [{ amountKop: 100 }, { doctorId: 'd-belov', amountKop: 70 }]);
    const r = await get('plan', march);
    expect(kpi(r, 'План на месяц')).toBe(100);
    expect(r.warning).toContain('не равна плану клиники');
  });

  it('не принимает ноль, повтор врача и неверный месяц', async () => {
    await expect(api.saveRevenuePlan('2027-03', [{ amountKop: 0 }])).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.saveRevenuePlan('2027-03', [{ amountKop: 1 }, { amountKop: 2 }])).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.saveRevenuePlan('2027-13', [])).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

it('неверный период отклоняется', async () => {
  await expect(get('revenue', { from: '2027-02-09', to: TODAY })).rejects.toMatchObject({ code: 'VALIDATION' });
});
