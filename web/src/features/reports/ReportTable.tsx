import type { Cell, CellKind, ReportSection } from '../../domain/reports';
import { formatKop } from '../../domain/money';
import { formatDate, formatDuration } from '../../domain/time';
import { Empty, numClass, Table } from '../../ui';
import r from './reports.module.css';

const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 });
const integer = new Intl.NumberFormat('ru-RU');

export function formatCell(value: Cell, kind: CellKind): string {
  if (value === null) return '—';
  if (typeof value === 'string') return kind === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatDate(value) : value;
  if (kind === 'money') return formatKop(value);
  if (kind === 'percent') return percent.format(value);
  if (kind === 'minutes') return formatDuration(value);
  return integer.format(value);
}

/** Дата, телефон и «Белов С. И.» не переносятся: в длинном списке перенос утраивает высоту строки. */
const isShort = (v: Cell) => typeof v === 'string' && v.length <= 18;

/** Таблица отчёта. Полоса показывает величину строки относительно самой большой в столбце. */
export function ReportTable({ section }: { section: ReportSection }) {
  const { title, columns, rows, strong, total, empty } = section;
  const isNum = (kind: CellKind) => kind !== 'text' && kind !== 'date';
  // Доля от целого меряется от 100 %, остальные величины — от максимума.
  const max = columns.map((c, i) => (c.bar ? Math.max(c.kind === 'percent' ? 1 : 0, ...rows.map((x) => Number(x[i]) || 0)) : 0));
  return (
    <section>
      <h3 className={r.section}>{title}</h3>
      {rows.length === 0 ? (
        <Empty>{empty ?? 'Данных нет.'}</Empty>
      ) : (
        <Table caption={title}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.label} scope="col" className={isNum(c.kind) ? numClass : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, n) => (
              <tr key={`${n}-${row[0]}`} className={strong?.[n] ? r.strong : undefined}>
                {row.map((v, i) => (
                  <td key={columns[i].label} className={isNum(columns[i].kind) ? numClass : isShort(v) ? r.short : undefined}>
                    {formatCell(v, columns[i].kind)}
                    {columns[i].bar && max[i] > 0 && (
                      <span className={r.track} aria-hidden="true">
                        <span className={r.bar} style={{ width: `${(Math.max(0, Number(v)) / max[i]) * 100}%` }} />
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {total && (
            <tfoot>
              <tr className={r.total}>
                {total.map((v, i) => (
                  <td key={columns[i].label} className={isNum(columns[i].kind) ? numClass : undefined}>
                    {formatCell(v, columns[i].kind)}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </Table>
      )}
    </section>
  );
}
