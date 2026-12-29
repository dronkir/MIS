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
    manager: ['finance', 'revenue', 'plan', 'doctor-kpi', 'load', 'visits', 'shift', 'debtors', 'discounts', 'rating', 'services', 'patients', 'materials'],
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

describe('Отчёты управляющей', () => {
  const cell = (r: Report, section: string, row: string, column: string) => {
    const t = r.sections.find((x) => x.title === section)!;
    return (t.rows.find((x) => x[0] === row) ?? t.total!)[t.columns.findIndex((c) => c.label === column)];
  };
  const sumOf = (r: Report, section: string, column: string) => {
    const t = r.sections.find((x) => x.title === section)!;
    return t.rows.reduce((n, x) => n + Number(x[t.columns.findIndex((c) => c.label === column)]), 0);
  };
  const full = () => get('finance', { view: 'full' });

  it('финансовый: выручка, деньги и расходы равны отчёту «Выручка» и разделу «Финансы»', async () => {
    const r = await full();
    const revenue = await get('revenue');
    const fin = await api.finance();
    const live = fin.operations.filter((o) => !o.cancelled);
    expect(kpi(r, 'Выручка')).toBe(kpi(revenue, 'Выручка'));
    expect(kpi(r, 'Получено денег')).toBe(kpi(revenue, 'Получено денег по чекам'));
    expect(kpi(r, 'Расходы клиники')).toBe(live.filter((o) => o.kind === 'expense').reduce((n, o) => n + o.amountKop, 0));
    expect(cell(r, 'Главные цифры', 'Средний чек визита', 'За период')).toBe(kpi(revenue, 'Средний чек визита'));
    // Остатки по счетам: та же цифра, что на экране «Финансы».
    for (const a of fin.accounts) expect(cell(r, 'Остатки на счетах', a.name, 'На конец'), a.name).toBe(a.balanceKop);
    expect(cell(r, 'Остатки на счетах', 'Итого', 'Перемещения')).toBe(0);
  });

  it('финансовый: разрезы полного отчёта складываются в итоги краткого', async () => {
    const r = await full();
    expect(sumOf(r, 'Выручка по направлениям', 'Выручка')).toBe(kpi(r, 'Выручка'));
    expect(sumOf(r, 'Выручка по врачам', 'Выручка')).toBe(kpi(r, 'Выручка'));
    expect(sumOf(r, 'Деньги пациентов: за что и как заплатили', 'Всего')).toBe(kpi(r, 'Получено денег'));
    expect(sumOf(r, 'По дням', 'Результат')).toBe(kpi(r, 'Денежный результат'));
    const main = (label: string) => Number(cell(r, 'Главные цифры', label, 'За период'));
    expect(main('Оказано услуг по прейскуранту') - main('Скидки') - main('Возвраты за услуги')).toBe(main('Выручка'));
    expect((await get('finance')).sections).toHaveLength(2);
  });

  it('финансовый: до начала учёта расходов результат не выдумывается', async () => {
    const r = await get('finance', { from: '2027-01-20' });
    expect(kpi(r, 'Расходы клиники')).toBeNull();
    expect(kpi(r, 'Денежный результат')).toBeNull();
    expect(r.warning).toContain('01.02.2027');
  });

  it('полный месяц сравнивается с прошлым месяцем, другой период — с таким же числом дней', async () => {
    const { previousPeriod } = await import('./managerReportsMock');
    expect(previousPeriod({ from: '2027-03-01', to: '2027-03-31' })).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(previousPeriod(FEB)).toEqual({ from: '2027-01-24', to: '2027-01-31' });
  });

  it('оказанные услуги: свод и список дают одну выручку', async () => {
    const all = kpi(await get('revenue'), 'Выручка');
    const summary = await get('services');
    expect(sumOf(summary, 'По услугам', 'Выручка')).toBe(all);
    expect(sumOf(summary, 'По разделам прейскуранта', 'Выручка')).toBe(all);
    expect(sumOf(await get('services', { view: 'list' }), 'Каждая услуга', 'К оплате')).toBe(all);
  });

  it('скидка с оплаты попадает в отчёт, возврат — нет', async () => {
    const before = await get('discounts');
    expect(kpi(before, 'Скидок на сумму')).toBe(cell(await get('finance'), 'Главные цифры', 'Скидки', 'За период'));
    const visit = (await api.toPay()).find((v) => v.patientId === 'p-andreeva')!;
    const due = (await api.paymentContext(visit.appointmentId)).lines.reduce((n, l) => n + l.dueKop, 0);
    const cut = due * 0.05;
    await api.pay({ appointmentId: visit.appointmentId, expectedDueKop: due, idempotencyKey: 'd1', discountId: 'repeat', tenders: [{ kind: 'cash', amountKop: due - cut }] });
    const after = await get('discounts');
    expect(kpi(after, 'Скидок на сумму')).toBe(Number(kpi(before, 'Скидок на сумму')) + cut);

    const [paid] = await api.refundable('p-andreeva');
    await api.refund({ patientId: 'p-andreeva', paymentId: paid.paymentId, expectedLeftKop: paid.leftKop, idempotencyKey: 'd2', reason: 'тест', lines: [{ renderedServiceId: paid.lines[0].renderedServiceId, amountKop: 100_00 }] } as never);
    expect(kpi(await get('discounts'), 'Скидок на сумму')).toBe(kpi(after, 'Скидок на сумму'));
    const fin = await full();
    expect(cell(fin, 'Главные цифры', 'Возвраты за услуги', 'За период')).toBe(100_00);
    expect(cell(fin, 'Деньги пациентов: за что и как заплатили', 'Возвраты пациентам', 'Всего')).toBe(-100_00);
  });

  it('посетившие пациенты: новые и визиты сходятся с «Визитами и пациентами», выручка — с «Выручкой»', async () => {
    const r = await get('patients');
    const visits = await get('visits');
    expect(kpi(r, 'Новых')).toBe(kpi(visits, 'Новых пациентов'));
    expect(kpi(r, 'Повторных')).toBe(kpi(visits, 'Повторных пациентов'));
    expect(kpi(r, 'Визитов')).toBe(kpi(visits, 'Состоялось визитов'));
    expect(sumOf(r, 'Все пациенты', 'Выручка')).toBe(kpi(await get('revenue'), 'Выручка'));
    const lost = (await get('patients', { view: 'no-next' })).sections[1];
    expect(lost.rows.length).toBeGreaterThan(0);
    expect(lost.rows.every((x) => x.at(-1) === null)).toBe(true);
  });

  it('рейтинг: места по убыванию, сумма равна выручке без сегодняшнего дня', async () => {
    const r = await get('rating');
    const values = r.sections[0].rows.map((x) => Number(x[3]));
    expect(values).toEqual([...values].sort((a, b) => b - a));
    expect(values.reduce((a, b) => a + b, 0)).toBe(kpi(await get('revenue', { to: '2027-02-07' }), 'Выручка'));
    const kpiHour = (await get('doctor-kpi', { view: 'hour' })).sections[0];
    for (const x of r.sections[0].rows) expect(x[6], String(x[1])).toBe(kpiHour.rows.find((y) => y[0] === x[1])!.at(-1));
    const hour = (await get('rating', { view: 'hour' })).sections[0].rows.map((x) => Number(x[6]));
    expect(hour).toEqual([...hour].sort((a, b) => b - a));
  });

  it('долги: сроки и расшифровка по услугам дают ту же сумму, что список должников', async () => {
    const r = await get('debtors');
    const debt = kpi(r, 'Пациенты должны клинике');
    expect(sumOf(r, 'Возраст долга', 'Долг')).toBe(debt);
    expect(sumOf(r, 'За какие услуги', 'Долг')).toBe(debt);
    expect(cell(await full(), 'Долги и обязательства на 08.02.2027', 'Пациенты должны клинике', 'Сумма')).toBe(debt);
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
