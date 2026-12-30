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
    admin: ['shift'],
    operator: [],
    accountant: [],
    owner: [],
    // Решение 30.12: оплату принимает врач. Список должников клиники он не видит.
    doctor: ['my-output', 'shift'],
    // Решение 29.12: ассистент принимает наличные, поэтому видит кассу за смену.
    assistant: ['shift', 'materials'],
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

  /** Строка финансового отчёта: в первом столбце номер, название во втором. */
  const fin = (r: Report, title: string, row: string) => {
    const t = r.sections.find((x) => x.title.includes(title))!;
    return (t.rows.find((x) => x[1] === row) ?? (t.total?.[1] === row ? t.total : undefined))!;
  };
  const TOTAL = 'Итого по кассам и счёту';

  it('финансовый краткий: деньги, услуги и расходы равны «Выручке» и разделу «Финансы»', async () => {
    const r = await get('finance');
    const revenue = await get('revenue');
    const ops = (await api.finance()).operations.filter((o) => !o.cancelled);
    const spent = ops.filter((o) => o.kind === 'expense').reduce((n, o) => n + o.amountKop, 0);
    const money = Number(kpi(r, 'Выручка от медицинских услуг'));
    expect(money).toBe(kpi(revenue, 'Получено денег по чекам'));
    expect(kpi(r, 'Сумма оказанных услуг')).toBe(kpi(revenue, 'Выручка'));
    expect(kpi(r, 'Расходы клиники')).toBe(spent);
    // Строки образца и то, что в него не вошло, вместе дают все расходы: новая статья не потеряется.
    const [listed, , other] = r.sections.slice(1).map((t) => t.rows.reduce((n, x) => n + Number(x[2]), 0));
    expect(listed).toBe(r.sections[1].total![2]);
    expect(listed + other).toBe(spent);
    expect(r.sections[3].total![2]).toBe(spent);
    expect(fin(r, 'Остаток', 'Выручки от медицинских услуг').slice(4)).toEqual([money - listed, (money - listed) / money]);
    expect(kpi(r, 'Рентабельность со всеми расходами')).toBe((money - spent) / money);
  });

  /** Столбец «Итого» полного отчёта: перед ним №, статья, две кассы, сейф и «Счёт». */
  const SUM = 6;

  it('финансовый полный: начало + доходы − расходы = конец по каждой кассе и счёту, конец равен «Финансам»', async () => {
    for (const from of [FEB.from, '2027-02-05']) {
      const r = await get('finance', { view: 'full', from });
      const total = (title: string) => fin(r, title, TOTAL);
      const [start, income, expense, end] = [total('на начало'), total('Доходы'), total('Расходы'), total('на конец')];
      for (let i = 2; i < end.length; i++) expect(Number(start[i]) + Number(income[i]) - Number(expense[i]), `${from}, столбец ${i}`).toBe(end[i]);
      expect(r.sections[0].columns.map((c) => c.label)).toEqual(['№', 'Статья', 'Касса: Кабинет 1', 'Касса: Кабинет 2', 'Сейф', 'Счёт', 'Итого']);
      expect(end.at(-1)).toBe((await api.finance()).accounts.reduce((n, a) => n + a.balanceKop, 0));
      expect(r.warning).toBeUndefined();
      // Группы складываются в итог, а строки под группой — в саму группу.
      for (const t of [r.sections[1], r.sections[2]]) {
        const sumWhere = (re: RegExp) => t.rows.filter((x) => re.test(String(x[0]))).reduce((n, x) => n + Number(x[SUM]), 0);
        expect(sumWhere(/^\d\.\d+$/)).toBe(t.total![SUM]);
        for (const g of t.rows.filter((x) => /^\d\.\d+$/.test(String(x[0])))) {
          const items = t.rows.filter((x) => String(x[0]).startsWith(`${g[0]}.`));
          if (items.length > 0) expect(items.reduce((n, x) => n + Number(x[SUM]), 0), String(g[1])).toBe(g[SUM]);
        }
      }
    }
  });

  it('финансовый полный: сдача наличных и взнос собственника не считаются расходом и доходом клиники', async () => {
    const r = await full();
    expect(fin(r, 'Расходы', 'Сдача наличных в банк')[SUM]).toBe(60_000_00);
    expect(fin(r, 'Доходы', 'Сдача наличных в банк')[SUM]).toBe(60_000_00);
    expect(fin(r, 'Расходы', 'Из них расходы клиники')[SUM]).toBe(kpi(r, 'Расходы клиники'));
    expect(fin(r, 'Доходы', 'Из них от пациентов')[SUM]).toBe(kpi(r, 'Выручка от медицинских услуг'));
    expect(JSON.stringify(r)).not.toContain('Общий %');
  });

  it('финансовый: аванс стоит отдельной строкой', async () => {
    const before = await full();
    await api.payAdvance({ patientId: 'p-andreeva', expectedAdvanceKop: 0, idempotencyKey: 'a1', tenders: [{ kind: 'cash', amountKop: 5000_00 }] } as never);
    const after = await full();
    expect(fin(after, 'Доходы', 'Взнос на лицевой счёт (авансы)')[SUM]).toBe(5000_00);
    expect(fin(after, 'Доходы', 'Выручка от медицинских услуг')[SUM]).toBe(fin(before, 'Доходы', 'Выручка от медицинских услуг')[SUM]);
  });

  it('финансовый: период до начала учёта обрезается, а рентабельность не выдумывается', async () => {
    const r = await get('finance', { from: '2027-01-20' });
    expect(r.period).toBe('01.02.2027 – 08.02.2027');
    expect(kpi(r, 'Рентабельность со всеми расходами')).toBe(kpi(await get('finance'), 'Рентабельность со всеми расходами'));
    const past = await get('finance', { from: '2027-01-20', to: '2027-01-25' });
    expect(kpi(past, 'Рентабельность со всеми расходами')).toBeNull();
    expect(past.warning).toContain('01.02.2027');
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
    expect(kpi(before, 'Скидок на сумму')).toBe(cell(await get('services'), 'По услугам', 'Итого', 'Скидки'));
    const visit = (await api.toPay()).find((v) => v.patientId === 'p-andreeva')!;
    const due = (await api.paymentContext(visit.appointmentId)).lines.reduce((n, l) => n + l.dueKop, 0);
    const cut = due * 0.05;
    await api.pay({ appointmentId: visit.appointmentId, expectedDueKop: due, idempotencyKey: 'd1', discountId: 'repeat', tenders: [{ kind: 'cash', amountKop: due - cut }] });
    const after = await get('discounts');
    expect(kpi(after, 'Скидок на сумму')).toBe(Number(kpi(before, 'Скидок на сумму')) + cut);

    const [paid] = await api.refundable('p-andreeva');
    await api.refund({ patientId: 'p-andreeva', paymentId: paid.paymentId, expectedLeftKop: paid.leftKop, idempotencyKey: 'd2', reason: 'тест', lines: [{ renderedServiceId: paid.lines[0].renderedServiceId, amountKop: 100_00 }] } as never);
    expect(kpi(await get('discounts'), 'Скидок на сумму')).toBe(kpi(after, 'Скидок на сумму'));
    expect(cell(await get('services'), 'По услугам', 'Итого', 'Возвраты')).toBe(100_00);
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
