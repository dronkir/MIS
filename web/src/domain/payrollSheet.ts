import type { PayrollRow, PayrollView } from '../data/contract';
import { ADJUSTMENTS, monthName, PAY_STEPS } from './payroll';
import type { Cell, Report } from './reports';
import { clinicParts, formatDate } from './time';

const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);
const manual = (r: PayrollRow, kind: 'bonus' | 'deduction') => sum(r.adjustments.filter((a) => a.kind === kind), (a) => a.amountKop);
const about = (r: PayrollRow) => `${r.positionText}${r.personal ? ', личные условия' : ''}${r.dismissedAt ? `, уволен ${formatDate(r.dismissedAt)}` : ''}`;
const accrued = (r: PayrollRow) => sum(r.lines, (l) => l.amountKop);

/** ЗП-09: ведомость за месяц для Excel. Те же строки, что на экране, вместе с расшифровкой и подписями. */
export function payrollSheet(view: PayrollView): Omit<Report, 'name'> {
  const { rows } = view;
  const issues = rows.flatMap((r) => r.issues.map((i): Cell[] => [r.name, i.level === 'error' ? 'Ошибка' : 'Проверьте', i.text]));
  return {
    title: 'Зарплата',
    period: monthName(view.month),
    warning: view.status === 'approved' ? undefined : view.partial ? 'Черновик: месяц ещё идёт, суммы изменятся. Платить по этому файлу нельзя.' : 'Черновик: расчёт не утверждён. Платить по этому файлу нельзя.',
    kpis: [
      { label: 'Начислено, до НДФЛ', value: view.totalKop, kind: 'money' },
      { label: 'Сотрудников', value: rows.length, kind: 'int' },
    ],
    sections: [
      {
        title: 'Ведомость',
        columns: [
          { label: 'Сотрудник', kind: 'text' },
          { label: 'Должность', kind: 'text' },
          { label: 'Рабочих дней', kind: 'int' },
          { label: 'Часов', kind: 'minutes' },
          { label: 'По схеме', kind: 'money' },
          { label: 'Премии вручную', kind: 'money' },
          { label: 'Удержания', kind: 'money' },
          { label: 'Итого до НДФЛ', kind: 'money' },
        ],
        rows: rows.map((r) => [r.name, about(r), r.workDays, r.workMin, accrued(r), manual(r, 'bonus'), -manual(r, 'deduction'), r.totalKop]),
        total: ['Итого', null, null, sum(rows, (r) => r.workMin), sum(rows, accrued), sum(rows, (r) => manual(r, 'bonus')), -sum(rows, (r) => manual(r, 'deduction')), view.totalKop],
      },
      {
        title: 'Расшифровка',
        columns: [
          { label: 'Сотрудник', kind: 'text' },
          { label: 'За что', kind: 'text' },
          { label: 'Сумма', kind: 'money' },
          { label: 'Как получилось', kind: 'text' },
        ],
        rows: rows.flatMap((r): Cell[][] => [
          ...r.lines.map((l) => [r.name, l.label, l.amountKop, [l.detail, ...(l.notes ?? [])].join('; ')]),
          // Лаборатория уже уменьшила процент выше: сумма здесь дала бы двойной вычет.
          ...r.adjustments.map((a) => [r.name, ADJUSTMENTS[a.kind], a.kind === 'lab' ? null : a.kind === 'deduction' ? -a.amountKop : a.amountKop, `${a.comment} (${a.who})${a.kind === 'lab' ? ', учтены в проценте' : ''}`]),
        ]),
        total: ['Итого', null, view.totalKop, null],
      },
      ...(issues.length > 0
        ? [
            {
              title: 'Обратите внимание',
              columns: [
                { label: 'Сотрудник', kind: 'text' as const },
                { label: 'Что', kind: 'text' as const },
                { label: 'Замечание', kind: 'text' as const },
              ],
              rows: issues,
            },
          ]
        : []),
      {
        title: 'Проверка расчёта',
        columns: [
          { label: 'Кто', kind: 'text' },
          { label: 'Подтвердил', kind: 'text' },
          { label: 'Дата', kind: 'date' },
        ],
        rows: PAY_STEPS.map(({ key, label }) => {
          const step = view.steps.find((x) => x.key === key);
          return [label, step?.by ?? 'Не подтверждено', step?.at ? clinicParts(step.at).date : null];
        }),
      },
    ],
    notes: ['Все суммы до вычета НДФЛ. Отпускные, больничные, налоги и взносы сюда не входят.'],
  };
}
