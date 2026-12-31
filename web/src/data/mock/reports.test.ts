import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import { EXPENSE_CATEGORIES, INVESTMENT_CATEGORY } from '../../domain/finance';
import { arrangeSection, REPORTS, reportsFor, type Report, type ReportName } from '../../domain/reports';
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
const REVENUE = 'Выручка по оказанным услугам';
const total = (r: Report, section = 0, column = 1) => r.sections[section].total![column];

const section = (r: Report, title: string) => r.sections.find((x) => x.title === title)!;

describe('Доступ к отчётам по ролям (ТЗ, раздел 2)', () => {
  const EXPECTED: Record<RoleCode, ReportName[]> = {
    admin: ['shift'],
    operator: [],
    accountant: [],
    owner: [],
    // Решение 30.12: оплату принимает врач. Список должников клиники он не видит.
    doctor: ['my-output', 'shift'],
    // Решение 30.12: касса у ассистента закрыта, остаются материалы.
    assistant: ['materials'],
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
    const [current] = await api.cashShifts();
    as('admin');
    expect(await api.cashShifts()).toHaveLength(1);
    // Период прошлых дней кассиру не помогает: сервер всё равно отдаёт только его смену.
    const r = await get('shift', { from: '2027-01-18', to: '2027-02-05' });
    expect(section(r, 'По сменам: сверка с Z-отчётом').rows.map((x) => x[0])).toEqual([`№ ${current.number} (открыта)`]);
    expect(section(r, 'Чеки').rows.every((x) => x[1] === TODAY)).toBe(true);
  });

  it('план выручки меняет только управляющая', async () => {
    for (const role of ['admin', 'doctor', 'assistant'] as const) {
      as(role);
      await expect(api.saveRevenuePlan('2027-02', [])).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      await expect(api.revenuePlan('2027-02')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    }
  });

  it('ассистент видит расход материалов со стоимостью (решение 30.12)', async () => {
    as('assistant');
    const r = await get('materials');
    expect(r.sections[0].rows.length).toBeGreaterThan(0);
    expect(r.kpis.some((k) => k.kind === 'money') || r.sections.some((s) => s.columns.some((c) => c.kind === 'money'))).toBe(true);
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
    const all = kpi(await get('revenue'), REVENUE);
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
    const fin = (await api.finance()).operations.filter((o) => o.auto && o.date >= FEB.from).reduce((n, o) => n + o.amountKop, 0);
    expect(total(r, 0, 2)).toBe(fin);
    const shift = await get('shift');
    const byRegister = section(shift, 'По кассам');
    expect(byRegister.rows.map((x) => x[0])).toEqual(['Кабинет 1', 'Кабинет 2', 'Терминал самообслуживания']);
    expect(byRegister.rows.reduce((n, x) => n + Number(x[5]), 0)).toBe(fin);
    expect(kpi(shift, 'Принято')).toBe(fin);
    let days = 0;
    for (let d = 1; d <= 8; d++) days += Number(kpi(await get('shift', { from: `2027-02-0${d}`, to: `2027-02-0${d}` }), 'Принято'));
    expect(days).toBe(fin);
    let registers = 0;
    for (const registerId of ['r1', 'r2', 'kiosk']) registers += Number(kpi(await get('shift', { registerId }), 'Принято'));
    expect(registers).toBe(fin);
  });

  it('после оплаты долга деньги растут, выручка нет', async () => {
    const before = await get('revenue');
    const [visit] = await api.toPay();
    const due = (await api.paymentContext(visit.appointmentId)).lines.reduce((n, l) => n + l.dueKop, 0);
    await api.pay({ appointmentId: visit.appointmentId, expectedDueKop: due, idempotencyKey: 'r1', tenders: [{ kind: 'cash', amountKop: due }] });
    const after = await get('revenue');
    expect(kpi(after, REVENUE)).toBe(kpi(before, REVENUE));
    expect(kpi(after, 'Получено денег по чекам')).toBe(Number(kpi(before, 'Получено денег по чекам')) + due);
  });

  it('Z-отчёт: смены сходятся, в одной расхождение объяснено непробитым чеком', async () => {
    const r = await get('shift', { from: '2027-01-18' });
    const table = section(r, 'По сменам: сверка с Z-отчётом');
    expect(table.rows.length).toBe((await api.cashShifts()).length);
    expect(table.rows.filter((x) => x.at(-1) !== 0 && x.at(-1) !== null)).toHaveLength(1);
    expect(r.warning).toContain('не пробиты чеки №');
  });

  it('у открытой смены сверки с Z-отчётом ещё нет, это не ноль', async () => {
    expect(kpi(await get('shift', { from: TODAY }), 'Расхождение с Z-отчётом')).toBeNull();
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
    const sumWhere = (f: (o: (typeof ops)[number]) => boolean) => ops.filter((o) => o.date >= FEB.from && o.kind === 'expense' && f(o)).reduce((n, o) => n + o.amountKop, 0);
    const invested = sumWhere((o) => o.category === INVESTMENT_CATEGORY);
    const spent = sumWhere((o) => ![INVESTMENT_CATEGORY, 'Выплата собственнику'].includes(o.category!));
    const money = Number(kpi(r, 'Выручка от медицинских услуг'));
    expect(money).toBe(kpi(revenue, 'Получено денег по чекам'));
    expect(kpi(r, 'Сумма оказанных услуг')).toBe(kpi(revenue, REVENUE));
    expect(kpi(r, 'Расходы клиники')).toBe(spent);
    expect(kpi(r, 'Инвестиционные расходы')).toBe(invested);
    expect(invested).toBeGreaterThan(0);
    // Все строки вместе дают все расходы: новая статья не потеряется.
    expect(r.sections[1].rows.reduce((n, x) => n + Number(x[2]), 0)).toBe(spent);
    expect(r.sections[1].total![2]).toBe(spent);
    for (const name of ['ЗТЛ (лаборатория)', 'Налоги', 'Холдинг', 'Эквайринг']) expect(Number(fin(r, 'Расходы', name)[2]), name).toBeGreaterThan(0);
    expect(fin(r, 'Остаток', 'Выручки от медицинских услуг').slice(4)).toEqual([money - spent, (money - spent) / money]);
    expect(kpi(r, 'Рентабельность')).toBe((money - spent) / money);
  });

  it('каждая статья расходов попадает в строку краткого отчёта, кроме инвестиций и выплат собственнику', async () => {
    const manager = await import('./managerReportsMock');
    const listed = manager.BRIEF_ROWS.flatMap(([, categories]) => categories);
    expect([...listed, INVESTMENT_CATEGORY, 'Выплата собственнику'].sort()).toEqual([...EXPENSE_CATEGORIES].sort());
  });

  /** Столбец «Итого» полного отчёта: перед ним №, статья, две кассы, сейф и «Счёт». */
  const SUM = 6;

  it('финансовый полный: начало + доходы − расходы = конец по каждой кассе и счёту, конец равен «Финансам»', async () => {
    for (const from of ['2027-01-01', FEB.from, '2027-02-05']) {
      const r = await get('finance', { view: 'full', from });
      const total = (title: string) => fin(r, title, TOTAL);
      const [start, income, expense, invest, end] = [total('на начало'), total('Доходы'), total('. Расходы'), total('Прочее (инвест'), total('на конец')];
      for (let i = 2; i < end.length; i++) expect(Number(start[i]) + Number(income[i]) - Number(expense[i]) - Number(invest[i]), `${from}, столбец ${i}`).toBe(end[i]);
      expect(r.sections[0].columns.map((c) => c.label)).toEqual(['№', 'Статья', 'Касса: Кабинет 1', 'Касса: Кабинет 2', 'Сейф', 'Счёт', 'Итого']);
      expect(end.at(-1)).toBe((await api.finance()).accounts.reduce((n, a) => n + a.balanceKop, 0));
      expect(r.warning).toBeUndefined();
      // Группы складываются в итог, а строки под группой — в саму группу.
      for (const t of [r.sections[1], r.sections[2], r.sections[3]]) {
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
    expect(fin(r, '. Расходы', 'Сдача наличных в банк')[SUM]).toBe(60_000_00);
    expect(fin(r, 'Доходы', 'Сдача наличных в банк')[SUM]).toBe(60_000_00);
    expect(fin(r, '. Расходы', 'Из них расходы клиники')[SUM]).toBe(kpi(r, 'Расходы клиники'));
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
    const r = await get('finance', { from: '2026-12-20' });
    expect(r.period).toBe('01.01.2027 – 08.02.2027');
    expect(kpi(r, 'Рентабельность')).toBe(kpi(await get('finance', { from: '2027-01-01' }), 'Рентабельность'));
    const past = await get('finance', { from: '2026-12-20', to: '2026-12-25' });
    expect(kpi(past, 'Рентабельность')).toBeNull();
    expect(past.warning).toContain('01.01.2027');
  });

  it('полный месяц сравнивается с прошлым месяцем, другой период — с таким же числом дней', async () => {
    const { previousPeriod } = await import('./managerReportsMock');
    expect(previousPeriod({ from: '2027-03-01', to: '2027-03-31' })).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(previousPeriod(FEB)).toEqual({ from: '2027-01-24', to: '2027-01-31' });
  });

  it('оказанные услуги: свод и список дают одну выручку', async () => {
    const all = kpi(await get('revenue'), REVENUE);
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
    expect(kpi(r, 'Первичных')).toBe(kpi(visits, 'Новых пациентов'));
    expect(kpi(r, 'Повторных')).toBe(kpi(visits, 'Повторных пациентов'));
    expect(kpi(r, 'Визитов')).toBe(kpi(visits, 'Состоялось визитов'));
    expect(sumOf(r, 'Все пациенты', 'Выручка')).toBe(kpi(await get('revenue'), REVENUE));
    const lost = (await get('patients', { view: 'no-next' })).sections[1];
    expect(lost.rows.length).toBeGreaterThan(0);
    expect(lost.rows.every((x) => x.at(-1) === null)).toBe(true);
  });

  it('рейтинг: места по убыванию, сумма равна выручке без сегодняшнего дня', async () => {
    const r = await get('rating');
    const values = r.sections[0].rows.map((x) => Number(x[3]));
    expect(values).toEqual([...values].sort((a, b) => b - a));
    expect(values.reduce((a, b) => a + b, 0)).toBe(kpi(await get('revenue', { to: '2027-02-07' }), REVENUE));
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

describe('Фильтры, столбцы и сортировка (30.12)', () => {
  it('прошлый месяц в финансовом отчёте заполнен цифрами, в обеих формах', async () => {
    const jan = { from: '2027-01-01', to: '2027-01-31' };
    const brief = await get('finance', jan);
    expect(brief.kpis.every((k) => Number(k.value) !== 0)).toBe(true);
    expect(brief.warning).toBeUndefined();
    const full = await get('finance', { ...jan, view: 'full' });
    expect(full.sections.at(-1)!.total).toEqual((await get('finance', { view: 'full' })).sections[0].total);
  });

  it('отчёты по врачам: фильтр оставляет одного врача и его цифры', async () => {
    for (const name of ['doctor-kpi', 'rating', 'load'] as const) {
      const at = name === 'load' ? 1 : 0;
      const name0 = name === 'rating' ? 1 : 0;
      const all = (await get(name)).sections[at].rows.find((x) => String(x[name0]).startsWith('Белов'))!;
      expect((await get(name, { doctorId: 'd-belov' })).sections[at].rows, name).toEqual([all]);
    }
  });

  it('оказанные услуги: фильтр по пациенту и по услуге', async () => {
    const all = section(await get('services', { view: 'list' }), 'Каждая услуга').rows;
    const [patient, service] = [String(all[0][1]), String(all[0][3])];
    const serviceId = (await api.directory()).services.find((x) => x.name === service)!.id;
    const rows = async (q: Partial<ReportQuery>) => section(await get('services', { view: 'list', ...q }), 'Каждая услуга').rows;
    expect(await rows({ serviceId })).toEqual(all.filter((x) => x[3] === service));
    expect(await rows({ patient: patient.toUpperCase() })).toEqual(all.filter((x) => x[1] === patient));
    expect(await rows({ patient: 'такого нет' })).toEqual([]);
  });

  it('посетившие: первичные и повторные вместе дают всех', async () => {
    const [all, first, repeat] = await Promise.all([get('patients'), get('patients', { visitType: 'first' }), get('patients', { visitType: 'repeat' })]);
    for (const label of ['Пациентов', 'Визитов']) expect(Number(kpi(first, label)) + Number(kpi(repeat, label)), label).toBe(kpi(all, label));
    expect(kpi(first, 'Повторных')).toBe(0);
    expect(kpi(repeat, 'Первичных')).toBe(0);
  });

  const table = { title: 'T', columns: [{ label: '№', kind: 'text' as const }, { label: 'Врач', kind: 'text' as const }, { label: 'Сумма', kind: 'money' as const }], rows: [['1', 'Б', 5], ['2', 'А', null], ['3', 'В', 10]], total: ['', 'Итого', 15] };

  it('скрывает столбец вместе с итогом, название строки скрыть нельзя', () => {
    const r = arrangeSection(table, { hidden: ['№', 'Врач'] });
    expect(r.columns.map((c) => c.label)).toEqual(['Врач', 'Сумма']);
    expect(r.rows[0]).toEqual(['Б', 5]);
    expect(r.total).toEqual(['Итого', 15]);
  });

  it('сортирует, пустые значения всегда внизу; форму с номерами статей не трогает', () => {
    const order = (desc: boolean, ordered = false) => arrangeSection({ ...table, ordered }, { sort: { label: 'Сумма', desc } }).rows.map((x) => x[0]);
    expect(order(true)).toEqual(['3', '1', '2']);
    expect(order(false)).toEqual(['1', '3', '2']);
    expect(order(false, true)).toEqual(['1', '2', '3']);
  });
});
