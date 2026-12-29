import { useEffect, useRef, useState } from 'react';
import { api } from '../../data/api';
import type { PaySchemesView } from '../../data/contract';
import { useOperationalMutation, usePayPreview } from '../../data/queries';
import { isMoneyMetric, KPI_HINT, KPI_LABEL, type KpiMetric } from '../../domain/doctorKpi';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import {
  monthName,
  monthStartText,
  newKpiItem,
  newRule,
  type PayKpi,
  type PayRule,
  type PayRuleKind,
  type PayScheme,
  type PayTarget,
  RULE_LABEL,
  rulesFor,
  schemeProblem,
  schemeWarnings,
  SCOPE_LABEL,
  scopesFor,
  versionFor,
} from '../../domain/payroll';
import { type Direction, DIRECTION_LABEL } from '../../domain/pricelist';
import { shiftMonth } from '../../domain/roster';
import type { Position } from '../../domain/staff';
import type { Kop } from '../../domain/types';
import { Button, Callout, Card, numClass, SelectField, Table, TextField, useDebounced, useToast } from '../../ui';
import shared from '../shared/backoffice.module.css';
import s from './payroll.module.css';

type Keyed = { key: number; rule: PayRule };

/** ЗП-01, ЗП-02: схема собирается из правил, рядом сразу видно, сколько по ней получат люди. */
export function SchemeForm({ view, target, onDone }: { view: PaySchemesView; target: PayTarget; onDone: () => void }) {
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void box.current?.scrollIntoView?.({ block: 'start' });
  }, []);

  const personal = target.startsWith('employee:');
  const employee = view.employees.find((e) => `employee:${e.id}` === target);
  const row = [...view.positions, ...view.personal].find((r) => r.target === target);
  const position: Position = row?.position ?? employee?.position ?? 'other';
  const own = versionFor(row?.versions ?? [], view.month)?.scheme;
  // Личные условия начинаются с копии схемы должности: обычно меняют одну цифру.
  const base = employee && view.positions.find((r) => r.target === employee.base);
  const initial = own ?? versionFor(base?.versions ?? [], view.month)?.scheme;

  const seq = useRef(0);
  const keyed = (rule: PayRule): Keyed => ({ key: ++seq.current, rule });
  const [rules, setRules] = useState<Keyed[]>(() => (initial?.rules ?? []).map(keyed));
  const [guaranteeKop, setGuarantee] = useState(initial?.guaranteeKop ?? 0);
  const [firstMonth, setFirstMonth] = useState(initial?.guaranteeFirstMonth ?? false);
  const [normHours, setNorm] = useState(initial?.normHours);
  const [unpaid, setUnpaid] = useState(initial?.unpaid ?? false);
  const [from, setFrom] = useState(view.firstOpenMonth);
  const save = useOperationalMutation(api.setPayScheme);

  const scheme: PayScheme = unpaid ? { rules: [], unpaid: true } : { rules: rules.map((r) => r.rule), ...(guaranteeKop > 0 && { guaranteeKop, ...(firstMonth && { guaranteeFirstMonth: true as const }) }), ...(normHours !== undefined && { normHours }) };
  const usesNorm = guaranteeKop > 0 || rules.some((r) => r.rule.kind === 'salary');
  const problem = schemeProblem(scheme, position);
  const warnings = schemeWarnings(scheme);
  const months: string[] = [];
  for (let m = view.firstOpenMonth; m <= shiftMonth(view.month, 3); m = shiftMonth(m, 1)) months.push(m);

  const patch = (key: number, rule: PayRule) => setRules((list) => list.map((x) => (x.key === key ? { key, rule } : x)));
  const submit = (next: PayScheme | null) =>
    save.mutate(
      { target, from, scheme: next },
      {
        onSuccess: () => {
          toast.notify(next ? `Схема сохранена, действует с ${monthStartText(from)}.` : 'Личные условия отменены, действует схема должности.');
          onDone();
        },
        onError: toast.fail,
      },
    );

  return (
    <div ref={box}>
      <Card accent aria-labelledby="scheme-form">
        <h2 id="scheme-form" className={s.h2}>
          {personal ? `Личные условия: ${employee?.name ?? row?.label}` : `Схема оплаты: ${row?.label}`}
        </h2>

        <label className={s.check}>
          <input type="checkbox" checked={unpaid} onChange={(e) => setUnpaid(e.target.checked)} />
          Зарплата не начисляется (собственник, бухгалтер на аутсорсе)
        </label>

        {!unpaid && (
          <div className={shared.lines}>
            {rules.map(({ key, rule }) => (
              <fieldset key={key} className={s.rule}>
                <legend>{RULE_LABEL[rule.kind]}</legend>
                <RuleFields rule={rule} position={position} onChange={(r) => patch(key, r)} />
                <Button variant="ghost" aria-label={`Убрать правило «${RULE_LABEL[rule.kind]}»`} onClick={() => setRules((list) => list.filter((x) => x.key !== key))}>
                  Убрать
                </Button>
              </fieldset>
            ))}
          </div>
        )}

        <div className={shared.grid}>
          {!unpaid && (
            <>
              <SelectField label="Добавить правило" value="" onChange={(e) => e.target.value && setRules((list) => [...list, keyed(newRule(e.target.value as PayRuleKind, position))])}>
                <option value="">— выберите —</option>
                {rulesFor(position).map((k) => (
                  <option key={k} value={k}>
                    {RULE_LABEL[k]}
                  </option>
                ))}
              </SelectField>
              <KopField label="Гарантированный минимум, ₽" kop={guaranteeKop} onKop={setGuarantee} hint="Вышло меньше: система доплатит. За неполный месяц уменьшается по часам." />
              {guaranteeKop > 0 && (
                <SelectField label="Когда действует минимум" value={firstMonth ? 'first' : 'always'} onChange={(e) => setFirstMonth(e.target.value === 'first')}>
                  <option value="always">каждый месяц</option>
                  <option value="first">только в первый месяц работы</option>
                </SelectField>
              )}
              {(usesNorm || normHours !== undefined) && <NumberField label="Норма часов в месяц" value={normHours} onValue={setNorm} hint="Нужна для оклада и минимума. Пусто: часы по утверждённому графику." />}
            </>
          )}
          <SelectField label="Действует с *" value={from} onChange={(e) => setFrom(e.target.value)} hint={from <= view.month ? 'Уже начавшийся месяц тоже пересчитается.' : undefined}>
            {months.map((m) => (
              <option key={m} value={m}>
                {monthName(m)}
              </option>
            ))}
          </SelectField>
        </div>

        {warnings.length > 0 && (
          <Callout tone="warn">
            <ul className={shared.list}>
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Callout>
        )}
        {problem ? <Callout tone="neutral">{problem}</Callout> : <Preview view={view} target={target} scheme={scheme} />}

        <div className={shared.formActions}>
          <Button variant="primary" disabled={Boolean(problem) || save.isPending} onClick={() => submit(scheme)}>
            Сохранить схему
          </Button>
          <Button variant="ghost" onClick={onDone}>
            Отмена
          </Button>
          {personal && own && (
            <Button variant="danger" disabled={save.isPending} onClick={() => submit(null)}>
              Вернуть к схеме должности
            </Button>
          )}
        </div>
        <span className={shared.muted}>Если новая схема хуже прежней, сначала оформите это с сотрудником: соглашением или уведомлением за два месяца (ст. 72 и 74 ТК РФ).</span>
      </Card>
    </div>
  );
}

/** Рубли с копейками. Текст хранится отдельно, чтобы не мешать вводу «2500,5». */
export function KopField({ label, kop, onKop, hint }: { label: string; kop: Kop; onKop: (kop: Kop) => void; hint?: string }) {
  const [text, setText] = useState(kopToInput(kop));
  return (
    <TextField
      label={label}
      hint={hint}
      inputMode="decimal"
      value={text}
      error={text.trim() && parseRub(text) === 0 ? 'Сумма больше нуля, например 2500' : undefined}
      onChange={(e) => {
        setText(e.target.value);
        onKop(parseRub(e.target.value));
      }}
    />
  );
}

/** Пустое поле — undefined, не число — NaN: такую схему не пропустит проверка. */
function NumberField({ label, value, onValue, hint, placeholder }: { label: string; value?: number; onValue: (n: number | undefined) => void; hint?: string; placeholder?: string }) {
  const [text, setText] = useState(value ? String(value).replace('.', ',') : '');
  return (
    <TextField
      label={label}
      hint={hint}
      placeholder={placeholder}
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const raw = e.target.value.trim().replace(',', '.');
        onValue(raw ? Number(raw) : undefined);
      }}
    />
  );
}

function RuleFields({ rule, position, onChange }: { rule: PayRule; position: Position; onChange: (r: PayRule) => void }) {
  const scopes = scopesFor(position, rule.kind);
  const scope = 'scope' in rule && (
    <SelectField label={rule.kind === 'visit' ? 'Чьи визиты' : 'Чья выручка'} value={rule.scope} onChange={(e) => onChange({ ...rule, scope: e.target.value, ...(rule.kind === 'percent' && e.target.value !== 'own' && { kpi: undefined }) } as PayRule)}>
      {scopes.map((x) => (
        <option key={x} value={x}>
          {SCOPE_LABEL[x]}
        </option>
      ))}
    </SelectField>
  );
  switch (rule.kind) {
    case 'salary':
      return (
        <div className={shared.grid}>
          <KopField label="Оклад за месяц, ₽ *" kop={rule.amountKop} onKop={(amountKop) => onChange({ ...rule, amountKop })} />
        </div>
      );
    case 'hour':
      return (
        <div className={shared.grid}>
          <KopField label="Ставка за час, ₽ *" kop={rule.rateKop} onKop={(rateKop) => onChange({ ...rule, rateKop })} hint="Часы по табелю, без обеда." />
        </div>
      );
    case 'shift':
      return (
        <div className={shared.grid}>
          <KopField label="Ставка, ₽ *" kop={rule.rateKop} onKop={(rateKop) => onChange({ ...rule, rateKop })} />
          <SelectField
            label="За что"
            value={rule.per}
            onChange={(e) => onChange({ ...rule, per: e.target.value as 'shift' | 'day' })}
            hint={rule.per === 'shift' ? 'Утро и вечер одного дня считаются двумя сменами. Если в дне есть обед, выберите «за рабочий день».' : 'Сколько бы часов ни было в этом дне.'}
          >
            <option value="shift">за смену</option>
            <option value="day">за рабочий день</option>
          </SelectField>
        </div>
      );
    case 'percent':
      return (
        <>
          <div className={shared.grid}>
            <NumberField label={rule.steps?.length ? 'Процент до первой ступени *' : 'Процент *'} value={rule.percent} onValue={(n) => onChange({ ...rule, percent: n ?? 0 })} />
            {scope}
            <SelectField label="С каких денег" value={rule.money} onChange={(e) => onChange({ ...rule, money: e.target.value as 'paid' | 'rendered' })} hint="Скидки и возвраты уже вычтены.">
              <option value="paid">с оплаченных услуг</option>
              <option value="rendered">с оказанных услуг, даже в долг</option>
            </SelectField>
          </div>
          <Steps steps={rule.steps ?? []} onChange={(steps) => onChange({ ...rule, steps: steps.length > 0 ? steps : undefined })} />
          {rule.scope === 'own' && <Kpi kpi={rule.kpi} onChange={(kpi) => onChange({ ...rule, kpi })} />}
          <details open={Boolean(rule.byDirection)} className={s.more}>
            <summary>Свой процент по направлениям</summary>
            <div className={s.directions}>
              {(Object.keys(DIRECTION_LABEL) as Direction[]).map((d) => (
                <NumberField
                  key={d}
                  label={`${DIRECTION_LABEL[d]}, %`}
                  placeholder="общий"
                  value={rule.byDirection?.[d]}
                  onValue={(n) => {
                    const { [d]: _, ...rest } = rule.byDirection ?? {};
                    const byDirection = n === undefined ? rest : { ...rest, [d]: n };
                    onChange({ ...rule, byDirection: Object.keys(byDirection).length > 0 ? byDirection : undefined });
                  }}
                />
              ))}
            </div>
          </details>
          <label className={shared.checkRow}>
            <input type="checkbox" checked={rule.minusLab ?? false} onChange={(e) => onChange({ ...rule, minusLab: e.target.checked || undefined })} />
            Вычитать затраты на лабораторию до начисления процента
          </label>
        </>
      );
    case 'visit':
      return (
        <>
          <div className={shared.grid}>
            <KopField label="За один визит, ₽ *" kop={rule.rateKop} onKop={(rateKop) => onChange({ ...rule, rateKop })} hint="Считаются только состоявшиеся визиты." />
            {scope}
          </div>
          <label className={shared.checkRow}>
            <input type="checkbox" checked={rule.firstOnly} onChange={(e) => onChange({ ...rule, firstOnly: e.target.checked })} />
            Только первичные пациенты
          </label>
        </>
      );
    case 'bonus':
      return (
        <div className={shared.grid}>
          <KopField label="Премия, ₽ *" kop={rule.amountKop} onKop={(amountKop) => onChange({ ...rule, amountKop })} />
          <KopField label="Если выручка за месяц не меньше, ₽ *" kop={rule.fromKop} onKop={(fromKop) => onChange({ ...rule, fromKop })} hint="Выручка: оказанные услуги со скидкой." />
          {scope}
        </div>
      );
  }
}

type Step = { fromKop: Kop; percent: number };
/** Ступени процента. Ключ — номер строки: строки добавляются и убираются только с конца. */
function Steps({ steps, onChange }: { steps: Step[]; onChange: (x: Step[]) => void }) {
  const patch = (i: number, x: Partial<Step>) => onChange(steps.map((y, n) => (n === i ? { ...y, ...x } : y)));
  return (
    <details open={steps.length > 0} className={s.more}>
      <summary>Ступени по выручке</summary>
      <p className={shared.muted}>Достигнутая ступень действует на всю выручку месяца, а не только на сумму сверх порога.</p>
      {steps.map((x, i) => (
        <div key={i} className={s.fields}>
          <KopField label={`Ступень ${i + 1}: выручка от, ₽`} kop={x.fromKop} onKop={(fromKop) => patch(i, { fromKop })} />
          <NumberField label="Процент" value={x.percent} onValue={(n) => patch(i, { percent: n ?? Number.NaN })} />
        </div>
      ))}
      <div className={shared.formActions}>
        <Button onClick={() => onChange([...steps, { fromKop: 0, percent: 0 }])}>Добавить ступень</Button>
        {steps.length > 0 && (
          <Button variant="ghost" onClick={() => onChange(steps.slice(0, -1))}>
            Убрать последнюю
          </Button>
        )}
      </div>
    </details>
  );
}

/** Доля хранится числом до 1, на экране — проценты. */
const fromPercent = (n: number | undefined) => (n === undefined ? 0 : Math.round(n * 100) / 10_000);
const toPercent = (n: number) => Math.round(n * 10_000) / 100;

/** Коэффициент показателей: каждый показатель попадает в красную, жёлтую или зелёную зону. */
function Kpi({ kpi, onChange }: { kpi?: PayKpi; onChange: (k: PayKpi | undefined) => void }) {
  const value = kpi ?? { red: 0.7, yellow: 0.85, items: [] };
  const metrics = Object.keys(KPI_LABEL) as KpiMetric[];
  const setItems = (items: PayKpi['items']) => onChange(items.length > 0 ? { ...value, items } : undefined);
  return (
    <details open={Boolean(kpi)} className={s.more}>
      <summary>Показатели врача</summary>
      <p className={shared.muted}>Процент умножается на средний коэффициент показателей. В зелёной зоне коэффициент 100 %.</p>
      {metrics.map((metric) => {
        const item = value.items.find((x) => x.metric === metric);
        const patch = (x: Partial<PayKpi['items'][number]>) => setItems(value.items.map((y) => (y.metric === metric ? { ...y, ...x } : y)));
        const unit = isMoneyMetric(metric) ? '₽' : '%';
        const field = (label: string, key: 'redBelow' | 'greenFrom') =>
          item &&
          (isMoneyMetric(metric) ? (
            <KopField label={`${label}, ${unit}`} kop={item[key]} onKop={(n) => patch({ [key]: n })} />
          ) : (
            <NumberField label={`${label}, ${unit}`} value={toPercent(item[key])} onValue={(n) => patch({ [key]: fromPercent(n) })} />
          ));
        return (
          <div key={metric}>
            <label className={shared.checkRow}>
              <input type="checkbox" checked={Boolean(item)} onChange={(e) => setItems(e.target.checked ? metrics.flatMap((m) => value.items.find((x) => x.metric === m) ?? (m === metric ? [newKpiItem(m)] : [])) : value.items.filter((x) => x.metric !== metric))} />
              {KPI_LABEL[metric]}: {KPI_HINT[metric]}
            </label>
            {item && (
              <div className={s.fields}>
                <NumberField label="Вес" value={item.weight} onValue={(n) => patch({ weight: n ?? 0 })} />
                {field('Красная зона ниже', 'redBelow')}
                {field('Зелёная зона от', 'greenFrom')}
              </div>
            )}
          </div>
        );
      })}
      {kpi && (
        <div className={s.fields}>
          <NumberField label="Коэффициент красной зоны, %" value={toPercent(kpi.red)} onValue={(n) => onChange({ ...kpi, red: fromPercent(n) })} />
          <NumberField label="Коэффициент жёлтой зоны, %" value={toPercent(kpi.yellow)} onValue={(n) => onChange({ ...kpi, yellow: fromPercent(n) })} />
        </div>
      )}
    </details>
  );
}

function Preview({ view, target, scheme }: { view: PaySchemesView; target: PayTarget; scheme: PayScheme }) {
  const settled = useDebounced(scheme, 300);
  // Полный месяц показательнее начатого, поэтому берём прошлый, если он ещё открыт.
  const month = view.firstOpenMonth < view.month ? shiftMonth(view.month, -1) : view.month;
  const preview = usePayPreview({ target, scheme: settled, month }, true);
  const rows = preview.data ?? [];
  if (rows.length === 0) return null;
  return (
    <section className={shared.panel} aria-labelledby="pay-preview" aria-busy={preview.isFetching}>
      <h3 id="pay-preview" className={s.h2}>
        Проверка на данных: {monthName(month)}
      </h3>
      <Table caption="Сколько получат сотрудники по новой схеме">
        <thead>
          <tr>
            <th>Сотрудник</th>
            <th>Как получилось</th>
            <th className={numClass}>Сейчас</th>
            <th className={numClass}>По новой схеме</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td>{r.name}</td>
              <td>
                {r.lines.map((l, i) => (
                  <div key={i}>
                    {l.label}: {l.detail}
                    {l.notes?.map((n) => (
                      <span key={n} className={shared.muted}>
                        {n}
                      </span>
                    ))}
                  </div>
                ))}
                {r.issues.map((i) => (
                  <span key={i.text} className={shared.muted}>
                    {i.text}
                  </span>
                ))}
              </td>
              <td className={numClass}>{r.currentKop === null ? '—' : formatKop(r.currentKop)}</td>
              <td className={`${numClass} ${shared.strong}`}>{formatKop(r.nextKop)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}
