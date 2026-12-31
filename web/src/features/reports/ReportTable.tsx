import { arrangeSection, lockedColumns, type Cell, type CellKind, type ReportSection, type SectionLayout } from '../../domain/reports';
import { formatKop } from '../../domain/money';
import { formatDate, formatDuration } from '../../domain/time';
import { Button, Empty, numClass, Table } from '../../ui';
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
export function ReportTable({ section, layout, onLayout }: { section: ReportSection; layout: SectionLayout; onLayout: (l: SectionLayout) => void }) {
  const { title, columns, rows, strong, total, empty, ordered } = arrangeSection(section, layout);
  const { sort } = layout;
  // Числа интереснее с больших, текст с «А». Третий щелчок возвращает порядок отчёта.
  const toggle = (label: string, desc: boolean) => onLayout({ ...layout, sort: sort?.label !== label ? { label, desc } : sort.desc === desc ? { label, desc: !desc } : undefined });
  const isNum = (kind: CellKind) => kind !== 'text' && kind !== 'date';
  // Доля от целого меряется от 100 %, остальные величины — от максимума.
  const max = columns.map((c, i) => (c.bar ? Math.max(c.kind === 'percent' ? 1 : 0, ...rows.map((x) => Number(x[i]) || 0)) : 0));
  return (
    <section>
      <div className={r.head}>
        <h3 className={r.section}>{title}</h3>
        {rows.length > 0 && section.columns.length > 2 && <ColumnsMenu section={section} hidden={layout.hidden ?? []} onChange={(hidden) => onLayout({ ...layout, hidden })} />}
      </div>
      {rows.length === 0 ? (
        <Empty>{empty ?? 'Данных нет.'}</Empty>
      ) : (
        <Table caption={title}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.label} scope="col" className={isNum(c.kind) ? numClass : undefined} aria-sort={sort?.label === c.label ? (sort.desc ? 'descending' : 'ascending') : undefined}>
                  {ordered ? (
                    c.label
                  ) : (
                    <button type="button" className={r.sort} onClick={() => toggle(c.label, isNum(c.kind))}>
                      {c.label}
                      <span aria-hidden="true">{sort?.label === c.label ? (sort.desc ? ' ↓' : ' ↑') : ''}</span>
                    </button>
                  )}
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

function ColumnsMenu({ section, hidden, onChange }: { section: ReportSection; hidden: string[]; onChange: (hidden: string[]) => void }) {
  const locked = lockedColumns(section);
  const off = section.columns.filter((c) => hidden.includes(c.label) && !locked.includes(c.label)).length;
  return (
    <details className={r.menu}>
      <summary aria-label={`Столбцы таблицы «${section.title}»`}>Столбцы{off > 0 && `: скрыто ${off}`}</summary>
      <div className={r.menuList}>
        {section.columns.map((c) => (
          <label key={c.label}>
            <input type="checkbox" disabled={locked.includes(c.label)} checked={locked.includes(c.label) || !hidden.includes(c.label)} onChange={(e) => onChange(e.target.checked ? hidden.filter((x) => x !== c.label) : [...hidden, c.label])} />
            {c.label}
          </label>
        ))}
        {off > 0 && (
          <Button variant="ghost" onClick={() => onChange([])}>
            Показать все
          </Button>
        )}
      </div>
    </details>
  );
}
