import { beforeEach, describe, expect, it, vi } from 'vitest';
import { calculatePay, kpiCoef, newKpiItem, type PayFacts, type PayKpi, type PayRule, type PayScheme, schemeProblem } from '../../domain/payroll';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RosterDays } from '../../domain/roster';
import type { Permission, RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';
import { readSheet } from '../spreadsheet';

let api: MiniMisApi;
let as: (role: RoleCode) => void;
let viewAs: (viewer: { name: string; userId?: string; permissions: Permission[] }) => void;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, userId: role === 'manager' ? 'u-gromova' : undefined, permissions: ROLE_PERMISSIONS[role] });
  viewAs = m.setMockViewer;
  as('manager');
});

const JAN = '2027-01';
const FEB = '2027-02';
const rub = (n: number) => n * 100;
const row = async (id: string, month = JAN) => (await api.payroll(month)).rows.find((r) => r.employeeId === id)!;
const sign = async (month = JAN) => api.signPayroll(month, (await api.payroll(month)).totalKop);
/** Все три подписи; дальше снова работает управляющий. */
const approve = async (month = JAN) => {
  for (const role of ['manager', 'accountant', 'owner'] as const) {
    as(role);
    await sign(month);
  }
  as('manager');
};
const salary = (n: number): PayScheme => ({ rules: [{ kind: 'salary', amountKop: rub(n) }] });

/** Дни по 6 часов, начиная с первого числа. */
const days = (n: number): RosterDays =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`2027-01-${String(i + 1).padStart(2, '0')}`, { kind: 'work' as const, position: 'doctor' as const, shifts: [{ from: 540, to: 900 }] }]));
const facts = (p: Partial<PayFacts> = {}): PayFacts => ({ plan: days(10), days: days(10), services: {}, visits: {}, labKop: 0, ...p });
const total = (rules: PayRule[], f: PayFacts, guaranteeKop?: number) => calculatePay({ rules, guaranteeKop }, f).lines.reduce((n, l) => n + l.amountKop, 0);
const service = (rubles: number, p = {}) => ({ paidKop: rub(rubles), renderedKop: rub(rubles), ...p });

describe('Правила', () => {
  it('оклад уменьшается по часам, но не растёт за переработку', () => {
    const rules: PayRule[] = [{ kind: 'salary', amountKop: rub(60_000) }];
    expect(total(rules, facts())).toBe(rub(60_000));
    expect(total(rules, facts({ days: days(5) }))).toBe(rub(30_000));
    const over = calculatePay({ rules }, facts({ days: days(12) }));
    expect(over.lines[0].amountKop).toBe(rub(60_000));
    expect(over.issues[0].text).toContain('12 ч больше нормы');
    expect(calculatePay({ rules, normHours: 120 }, facts()).lines[0].amountKop).toBe(rub(30_000));
  });

  it('без часов в графике оклад посчитать не из чего', () => {
    expect(calculatePay(salary(60_000), facts({ plan: {} })).issues).toEqual([expect.objectContaining({ level: 'error' })]);
  });

  it('смена и рабочий день — разные единицы', () => {
    const double: RosterDays = { '2027-01-01': { kind: 'work', position: 'assistant', shifts: [{ from: 540, to: 900 }, { from: 960, to: 1320 }] }, '2027-01-02': { kind: 'sick' } };
    expect(total([{ kind: 'shift', per: 'shift', rateKop: rub(1000) }], facts({ days: double }))).toBe(rub(2000));
    expect(total([{ kind: 'shift', per: 'day', rateKop: rub(1000) }], facts({ days: double }))).toBe(rub(1000));
    expect(total([{ kind: 'hour', rateKop: rub(100) }], facts({ days: double }))).toBe(rub(1200));
  });

  it('процент: свой по направлению, лаборатория вычитается по проценту ортопедии', () => {
    const rule: PayRule = { kind: 'percent', scope: 'own', money: 'paid', percent: 30, byDirection: { ortho: 20 }, minusLab: true };
    const f = facts({ services: { own: [service(10_000, { direction: 'therapy' }), service(50_000, { direction: 'ortho' })] }, labKop: rub(20_000) });
    expect(total([rule], f)).toBe(rub(3_000 + 10_000 - 4_000));
    expect(total([{ ...rule, minusLab: undefined }], f)).toBe(rub(13_000));
  });

  it('процент от оплаченного не начисляется с долга', () => {
    const f = facts({ services: { own: [{ paidKop: rub(4000), renderedKop: rub(10_000) }] } });
    expect(total([{ kind: 'percent', scope: 'own', money: 'paid', percent: 10 }], f)).toBe(rub(400));
    expect(total([{ kind: 'percent', scope: 'own', money: 'rendered', percent: 10 }], f)).toBe(rub(1000));
  });

  it('гарантия доплачивает до минимума и уменьшается за неполный месяц', () => {
    const rules: PayRule[] = [{ kind: 'percent', scope: 'own', money: 'paid', percent: 10 }];
    const own = { own: [service(100_000)] };
    expect(total(rules, facts({ services: own }), rub(50_000))).toBe(rub(50_000));
    expect(total(rules, facts({ services: own, days: days(5) }), rub(50_000))).toBe(rub(25_000));
    expect(total(rules, facts({ services: own }), rub(5_000))).toBe(rub(10_000));
  });

  it('премия за выручку не считает поправки прошлых месяцев', () => {
    const rules: PayRule[] = [{ kind: 'bonus', scope: 'clinic', fromKop: rub(100_000), amountKop: rub(5_000) }];
    expect(total(rules, facts({ services: { clinic: [service(100_000)] } }))).toBe(rub(5_000));
    expect(total(rules, facts({ services: { clinic: [service(90_000), service(20_000, { late: true })] } }))).toBe(0);
  });

  it('ступень действует на всю выручку месяца', () => {
    const rule: PayRule = { kind: 'percent', scope: 'own', money: 'rendered', percent: 10, steps: [{ fromKop: rub(100_000), percent: 20 }, { fromKop: rub(200_000), percent: 30 }] };
    const at = (n: number) => total([rule], facts({ services: { own: [service(n)] } }));
    expect([at(99_999), at(100_000), at(200_000)]).toEqual([rub(9_999.9), rub(20_000), rub(60_000)]);
    // Поправка прошлого месяца ступень не сдвигает.
    expect(total([rule], facts({ services: { own: [service(90_000), service(50_000, { late: true })] } }))).toBe(rub(14_000));
  });

  it('коэффициент показателей: зоны, веса и пропуск показателя без данных', () => {
    const kpi: PayKpi = {
      red: 0.5,
      yellow: 0.8,
      items: [
        { metric: 'conversion', weight: 3, redBelow: 0.2, greenFrom: 0.4 },
        { metric: 'hour', weight: 1, redBelow: rub(1000), greenFrom: rub(2000) },
      ],
    };
    const values = (conversion: number | null, hour: number | null) => ({ conversion, hour, redirect: null, timing: null, check: null });
    expect(kpiCoef(kpi, values(0.4, rub(2000))).coef).toBe(1);
    expect(kpiCoef(kpi, values(0.2, rub(999))).coef).toBeCloseTo((3 * 0.8 + 0.5) / 4);
    expect(kpiCoef(kpi, values(null, rub(1000)))).toMatchObject({ coef: 0.8, missing: ['conversion'] });
    expect(kpiCoef(kpi, values(null, null)).coef).toBe(1);

    const rules: PayRule[] = [{ kind: 'percent', scope: 'own', money: 'rendered', percent: 10, kpi }];
    const r = calculatePay({ rules }, facts({ services: { own: [service(100_000)] }, kpi: values(null, rub(1000)) }));
    expect(r.lines[0]).toMatchObject({ amountKop: rub(8_000), notes: [expect.stringContaining('жёлтая зона')] });
    expect(r.issues[0].text).toContain('конверсия');
  });

  it('минимум первого месяца во втором не действует', () => {
    const s: PayScheme = { rules: [{ kind: 'percent', scope: 'own', money: 'paid', percent: 10 }], guaranteeKop: rub(50_000), guaranteeFirstMonth: true };
    const sum = (firstMonth: boolean) => calculatePay(s, facts({ firstMonth, services: { own: [service(100_000)] } })).lines.reduce((n, l) => n + l.amountKop, 0);
    expect([sum(true), sum(false)]).toEqual([rub(50_000), rub(10_000)]);
  });

  it('схема проверяется', () => {
    expect(schemeProblem({ rules: [] }, 'admin')).toBeTruthy();
    expect(schemeProblem(salary(0), 'admin')).toContain('сумму');
    expect(schemeProblem({ rules: [{ kind: 'percent', scope: 'own', money: 'paid', percent: 10 }] }, 'admin')).toBeTruthy();
    expect(schemeProblem({ rules: [{ kind: 'percent', scope: 'clinic', money: 'paid', percent: 101 }] }, 'admin')).toContain('0 до 100');
    expect(schemeProblem({ rules: [{ kind: 'percent', scope: 'clinic', money: 'paid', percent: Number.NaN }] }, 'admin')).toContain('0 до 100');
    expect(schemeProblem({ rules: [{ kind: 'visit', scope: 'own', rateKop: 100, firstOnly: false }] }, 'other')).toContain('не подходит');
    const percent = { kind: 'percent', scope: 'own', money: 'paid', percent: 10 } as const;
    expect(schemeProblem({ rules: [{ ...percent, steps: [{ fromKop: 200, percent: 20 }, { fromKop: 100, percent: 30 }] }] }, 'doctor')).toContain('по возрастанию');
    expect(schemeProblem({ rules: [{ ...percent, kpi: { red: 0.9, yellow: 0.8, items: [newKpiItem('timing')] } }] }, 'doctor')).toContain('красной зоны');
    expect(schemeProblem({ rules: [{ ...percent, kpi: { red: 0.8, yellow: 0.9, items: [newKpiItem('timing')] } }] }, 'doctor')).toContain('нормы');
  });
});

describe('Права', () => {
  it.each(['admin', 'operator', 'doctor', 'assistant'] as const)('%s не видит зарплату', async (role) => {
    as(role);
    const denied = { code: 'PERMISSION_DENIED' };
    await expect(api.paySchemes()).rejects.toMatchObject(denied);
    await expect(api.payroll(JAN)).rejects.toMatchObject(denied);
    await expect(api.setPayScheme({ target: 'position:admin', from: JAN, scheme: salary(1) })).rejects.toMatchObject(denied);
    await expect(api.previewPayScheme({ target: 'position:admin', scheme: salary(1), month: JAN })).rejects.toMatchObject(denied);
    await expect(api.addPayAdjustment({ month: JAN, employeeId: 'e-ivanova', kind: 'bonus', amountKop: 1, comment: 'x' })).rejects.toMatchObject(denied);
    await expect(api.signPayroll(JAN, 0)).rejects.toMatchObject(denied);
    await expect(api.returnPayroll(JAN, 'x')).rejects.toMatchObject(denied);
  });
});

describe('Схемы', () => {
  it('перечислены все должности штата, другая должность — по своему названию', async () => {
    const v = await api.paySchemes();
    expect(v.positions.map((p) => p.label)).toEqual(['Врач, терапевт', 'Врач, ортопед', 'Врач, хирург', 'Ассистент', 'Администратор', 'Оператор КЦ', 'Управляющий', 'Санитарка', 'Бухгалтер', 'Руководитель']);
    // У ортопеда личные условия, поэтому по схеме специализации он не считается.
    expect(v.positions[1].people).toEqual([]);
    expect(v.personal.map((p) => p.target)).toEqual(['employee:d-belov']);
  });

  it('новая должность без схемы останавливает утверждение', async () => {
    await api.createEmployee({ lastName: 'Техников', firstName: 'Пётр', middleName: '', position: 'other', jobTitle: 'Зубной техник', phone: '+7 900 000-77-77' });
    expect((await api.payroll(JAN)).blockers.join()).toContain('Техников');
    await expect(sign()).rejects.toMatchObject({ code: 'PAYROLL_BLOCKED' });
    await api.setPayScheme({ target: 'position:other:Зубной техник', from: JAN, scheme: salary(50_000) });
    expect((await api.payroll(JAN)).blockers).toEqual([]);
  });

  it('действует с выбранного месяца, прошлые не меняет', async () => {
    const before = (await row('e-ivanova')).totalKop;
    await api.setPayScheme({ target: 'position:admin', from: FEB, scheme: { rules: [{ kind: 'shift', per: 'shift', rateKop: rub(100) }] } });
    expect((await row('e-ivanova')).totalKop).toBe(before);
    // По 6 февраля включительно — шесть рабочих дней.
    expect((await row('e-ivanova', FEB)).totalKop).toBe(rub(600));
  });

  it('личные условия важнее схемы должности и отменяются', async () => {
    await api.setPayScheme({ target: 'employee:e-ivanova', from: JAN, scheme: { rules: [{ kind: 'hour', rateKop: rub(1) }] } });
    expect(await row('e-ivanova')).toMatchObject({ personal: true, totalKop: rub(72) });
    await api.setPayScheme({ target: 'employee:e-ivanova', from: JAN, scheme: null });
    expect((await row('e-ivanova')).personal).toBe(false);
  });

  it('предпросмотр ничего не сохраняет и не трогает личные условия', async () => {
    const before = (await api.payroll(JAN)).totalKop;
    const rows = await api.previewPayScheme({ target: 'position:doctor:хирург', scheme: { rules: [{ kind: 'shift', per: 'day', rateKop: rub(1000) }] }, month: JAN });
    expect(rows.map((r) => r.name)).not.toContain('Белов С. П.');
    expect(rows[0].nextKop).toBe(rub(12_000));
    expect((await api.payroll(JAN)).totalKop).toBe(before);
  });
});

describe('Расчёт месяца', () => {
  it('процент клиники сходится с отчётом «Выручка»', async () => {
    await api.setPayScheme({ target: 'position:manager', from: JAN, scheme: { rules: [{ kind: 'percent', scope: 'clinic', money: 'rendered', percent: 100 }] } });
    const report = await api.report({ name: 'revenue', from: '2027-01-01', to: '2027-01-31' });
    expect((await row('e-gromova')).totalKop).toBe(report.kpis[0].value);
  });

  it('проценты врачей в сумме равны выручке клиники', async () => {
    const all: PayScheme = { rules: [{ kind: 'percent', scope: 'own', money: 'paid', percent: 100 }] };
    for (const s of ['терапевт', 'хирург']) await api.setPayScheme({ target: `position:doctor:${s}`, from: JAN, scheme: all });
    await api.setPayScheme({ target: 'employee:d-belov', from: JAN, scheme: all });
    const report = await api.report({ name: 'revenue', from: '2027-01-01', to: '2027-01-31' });
    const doctors = (await api.payroll(JAN)).rows.filter((r) => r.employeeId.startsWith('d-'));
    expect(doctors.reduce((n, r) => n + r.totalKop, 0)).toBe(report.kpis[1].value);
  });

  it('ассистент получает процент только с визитов своего кабинета и смены', async () => {
    await api.setPayScheme({ target: 'position:assistant', from: JAN, scheme: { rules: [{ kind: 'percent', scope: 'assisted', money: 'rendered', percent: 100 }] } });
    const { rows } = await api.payroll(JAN);
    const of = (id: string) => rows.find((r) => r.employeeId === id)!.totalKop;
    const report = await api.report({ name: 'revenue', from: '2027-01-01', to: '2027-01-31' });
    expect(of('e-belkina')).toBeGreaterThan(0);
    // Оба работают в первом кабинете, второй остаётся без ассистента.
    expect(of('e-belkina') + of('e-sorokin')).toBeLessThan(Number(report.kpis[0].value));
  });

  it('показатели в зарплате те же, что в отчёте', async () => {
    const report = await api.report({ name: 'doctor-kpi', from: '2027-01-01', to: '2027-01-31' });
    const [, , conversion, , , timing] = report.sections[0].rows.find((r) => r[0] === 'Орлова Т. А.')!;
    const notes = (await row('d-orlova')).lines.flatMap((l) => l.notes ?? []).join('; ');
    for (const v of [conversion, timing]) expect(notes).toContain(`${String(Math.round(Number(v) * 1000) / 10).replace('.', ',')}`);
  });

  it('уволенный в этом месяце остаётся в расчёте', async () => {
    expect((await row('e-rybakov')).dismissedAt).toBe('2027-01-29');
    expect(await row('e-rybakov', FEB)).toBeUndefined();
  });

  it('оператору платят за первичных, которых он записал', async () => {
    const line = (await row('e-melnikova')).lines.find((l) => l.label === 'За первичные визиты')!;
    expect(line.amountKop).toBeGreaterThan(0);
  });

  it('премия, удержание и лаборатория требуют основания и меняют итог', async () => {
    const before = (await row('e-lapina')).totalKop;
    const add = (kind: 'bonus' | 'deduction' | 'lab', amountKop: number, employeeId = 'e-lapina', comment = 'Приказ') => api.addPayAdjustment({ month: JAN, employeeId, kind, amountKop, comment });
    await expect(add('bonus', rub(100), 'e-lapina', ' ')).rejects.toMatchObject({ code: 'VALIDATION' });
    await add('bonus', rub(1000));
    await add('deduction', rub(300));
    expect((await row('e-lapina')).totalKop).toBe(before + rub(700));
    const { id } = (await row('e-lapina')).adjustments[0];
    await api.removePayAdjustment(JAN, id);
    expect((await row('e-lapina')).totalKop).toBe(before - rub(300));

    await add('lab', rub(10_000), 'd-belov');
    expect((await row('d-belov')).lines.find((l) => l.label === 'Лаборатория')?.amountKop).toBe(-rub(3_000));
  });
});

describe('Утверждение', () => {
  it('идущий месяц и месяц не по порядку утвердить нельзя', async () => {
    const { blockers } = await api.payroll(FEB);
    expect(blockers).toEqual(['Месяц ещё не закончился.', 'Сначала нужно утвердить расчёт: Январь 2027.']);
  });

  it('закрывает суммы, схемы, ручные правки и табель', async () => {
    await expect(api.signPayroll(JAN, 1)).rejects.toMatchObject({ code: 'TOTAL_CHANGED' });
    await approve();
    const closed = { code: 'PAYROLL_CLOSED' };
    await expect(api.setPayScheme({ target: 'position:admin', from: JAN, scheme: salary(1) })).rejects.toMatchObject(closed);
    await expect(api.addPayAdjustment({ month: JAN, employeeId: 'e-lapina', kind: 'bonus', amountKop: 100, comment: 'x' })).rejects.toMatchObject(closed);
    await expect(api.changeRoster({ month: JAN, employeeId: 'e-lapina', dates: ['2027-01-20'], cell: null, reason: 'Болезнь' })).rejects.toMatchObject(closed);
    await expect(sign()).rejects.toMatchObject(closed);

    // Утверждённый расчёт возвращает только руководитель.
    await expect(api.returnPayroll(JAN, 'Забыли больничный')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('owner');
    await expect(api.returnPayroll(JAN, ' ')).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.returnPayroll(JAN, 'Забыли больничный');
    as('manager');
    await api.changeRoster({ month: JAN, employeeId: 'e-lapina', dates: ['2027-01-20'], cell: { kind: 'sick' }, reason: 'Болезнь' });
    expect((await api.payroll(JAN)).status).toBe('open');
  });

  it('подписи идут строго по порядку, суммы закрываются с первой', async () => {
    const denied = { code: 'PERMISSION_DENIED' };
    as('owner');
    await expect(sign()).rejects.toMatchObject(denied);
    as('manager');
    await sign();
    await expect(sign()).rejects.toMatchObject(denied);
    expect(await api.payroll(JAN)).toMatchObject({ status: 'review', next: 'accountant', canSign: false, canReturn: true });
    await expect(api.addPayAdjustment({ month: JAN, employeeId: 'e-lapina', kind: 'bonus', amountKop: 100, comment: 'x' })).rejects.toMatchObject({ code: 'PAYROLL_CLOSED' });
    as('owner');
    await expect(sign()).rejects.toMatchObject(denied);
    as('accountant');
    expect((await api.payroll(JAN)).canSign).toBe(true);
    await sign();
    as('owner');
    await sign();
    expect(await api.payroll(JAN)).toMatchObject({ status: 'approved', next: undefined, steps: [{ by: 'manager' }, { by: 'accountant' }, { by: 'owner' }] });
  });

  it('возврат с проверки снимает все подписи и показывает причину', async () => {
    await sign();
    as('accountant');
    await sign();
    as('owner');
    await api.returnPayroll(JAN, 'Нет приказа на премию');
    as('manager');
    expect(await api.payroll(JAN)).toMatchObject({ status: 'open', next: 'manager', canSign: true, returned: { by: 'owner', reason: 'Нет приказа на премию' } });
    await sign();
    expect((await api.payroll(JAN)).returned).toBeUndefined();
  });

  it('один человек с несколькими ролями не подтверждает дважды', async () => {
    viewAs({ name: 'Громова', userId: 'u-gromova', permissions: [...ROLE_PERMISSIONS.manager, ...ROLE_PERMISSIONS.accountant] });
    await sign();
    expect(await api.payroll(JAN)).toMatchObject({ canSign: false, samePerson: true });
    await expect(sign()).rejects.toMatchObject({ code: 'SAME_PERSON' });
  });

  it.each(['accountant', 'owner'] as const)('%s видит расчёт и схемы, но не меняет их', async (role) => {
    as(role);
    const denied = { code: 'PERMISSION_DENIED' };
    expect((await api.payroll(JAN)).rows.length).toBeGreaterThan(0);
    expect((await api.paySchemes()).positions.length).toBeGreaterThan(0);
    await expect(api.setPayScheme({ target: 'position:admin', from: JAN, scheme: salary(1) })).rejects.toMatchObject(denied);
    await expect(api.addPayAdjustment({ month: JAN, employeeId: 'e-ivanova', kind: 'bonus', amountKop: 1, comment: 'x' })).rejects.toMatchObject(denied);
  });

  it('кому зарплата не начисляется, того нет в расчёте', async () => {
    expect(await row('e-voronov')).toBeUndefined();
    await api.setPayScheme({ target: 'position:other:Бухгалтер', from: JAN, scheme: { rules: [{ kind: 'shift', per: 'day', rateKop: rub(1) }] } });
    expect(await row('e-sokolova')).toBeDefined();
    expect(schemeProblem({ rules: [{ kind: 'hour', rateKop: 1 }], unpaid: true }, 'other')).toBeTruthy();
  });

  it('возврат после утверждения уменьшает следующий месяц, а не прошлый', async () => {
    await approve();
    const before = await api.payroll(JAN);
    const paid = (await api.range('2027-01-18', '2027-01-31')).flatMap((d) => d.appointments).filter((a) => a.doctorId === 'd-orlova' && a.payment === 'paid');
    const pick = async () => {
      for (const { patientId } of paid)
        for (const p of await api.refundable(patientId))
          if (p.at.startsWith('2027-01') && p.lines[0].renderedServiceId && p.lines[0].leftKop >= rub(1000) && paid.some((a) => a.patientId === patientId && a.closedAt! <= p.at)) return p;
      throw new Error('нет январской оплаты');
    };
    const { paymentId, leftKop, lines: [line] } = await pick();
    await api.refund({ paymentId, lines: [{ renderedServiceId: line.renderedServiceId, amountKop: rub(1000) }], reason: 'Гарантия', expectedLeftKop: leftKop, idempotencyKey: 'k1' });
    expect(await api.payroll(JAN)).toEqual(before);
    const late = (await api.payroll(FEB)).rows.flatMap((r) => r.lines).filter((l) => l.label.includes('поправка'));
    // Врачу, ассистенту его смены и управляющей: у всех троих есть процент с этой услуги.
    expect(late.length).toBe(3);
    expect(late.every((l) => l.amountKop < 0)).toBe(true);
  });

  it('ведомость в Excel сходится с экраном и до утверждения помечена черновиком', async () => {
    await api.addPayAdjustment({ month: JAN, employeeId: 'e-ivanova', kind: 'bonus', amountKop: rub(5000), comment: 'Подмена' });
    await api.addPayAdjustment({ month: JAN, employeeId: 'e-ivanova', kind: 'deduction', amountKop: rub(1000), comment: 'Аванс' });
    const read = async () => {
      const { fileName, file } = await api.exportPayroll(JAN);
      return { fileName, cells: await readSheet(new File([file], fileName)) };
    };
    const { totalKop, rows } = await api.payroll(JAN);
    const draft = await read();
    expect(draft.fileName).toBe('Зарплата, Январь 2027, черновик.xlsx');
    expect(JSON.stringify(draft.cells)).toContain('Платить по этому файлу нельзя');
    const totals = draft.cells.filter((r) => r[0] === 'Итого');
    expect([totals[0][7], totals[1][2]].map(Number)).toEqual([totalKop / 100, totalKop / 100]);
    // Расшифровка складывается в итог ведомости, по схеме + премии − удержания дают ту же сумму.
    const from = draft.cells.findIndex((r) => r[0] === 'Расшифровка') + 2;
    const parts = draft.cells.slice(from, draft.cells.indexOf(totals[1]));
    expect(Math.round(parts.reduce((n, r) => n + Number(r[2]), 0) * 100)).toBe(totalKop);
    expect(Math.round((Number(totals[0][4]) + Number(totals[0][5]) + Number(totals[0][6])) * 100)).toBe(totalKop);
    expect(rows.every((r) => draft.cells.some((c) => c[0] === r.name))).toBe(true);
    await approve();
    const final = await read();
    expect(final.fileName).toBe('Зарплата, Январь 2027.xlsx');
    expect(JSON.stringify(final.cells)).not.toContain('Черновик');
    as('admin');
    await expect(api.exportPayroll(JAN)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});
