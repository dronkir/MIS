import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { allCounted, byExpiry, INVENTORY_STATUS, inventoryDiff, SHORTAGE_CAUSES, isCounted, lineDiff, lineDiffKop, type CountLine, type Inventory, unitsValue } from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { clinicParts, formatDate } from '../../domain/time';
import { Badge, Button, Callout, controlClass, Empty, Kpi, Modal, numClass, PageHeader, Segmented, SelectField, Table, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { usePrintSheet } from '../shared/printSheet';
import { ReasonModal } from '../shared/ReasonModal';
import d from './InventoryDoc.module.css';
import { FoundBatches } from './FoundBatches';
import { InventorySheet } from './InventorySheet';

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const kopText = (kop?: number) => (kop ? ` на ${formatKop(kop)}` : '');
const stamp = (x: { at: string; by: string }) => `${x.by}, ${formatDate(clinicParts(x.at).date)}`;

/** Документ инвентаризации: черновик с подсчётом → проведение. Остатки меняют документы, которые оно создаёт. */
export function InventoryDoc({ view, id }: { view: MaterialsView; id: string }) {
  const toast = useToast();
  const [ask, setAsk] = useState<'apply' | 'cancel' | null>(null);
  const [only, setOnly] = useState<'all' | 'diff'>('all');
  const { print, portal } = usePrintSheet('inventory');
  const [cause, setCause] = useState('');
  const apply = useOperationalMutation((shortageCause?: string) => api.applyInventory(id, shortageCause));
  const cancel = useOperationalMutation((reason: string) => api.cancelInventory(id, reason));

  const found = view.inventories.find((i) => i.id === id);
  const back = { to: '/materials/inventory', label: 'Все инвентаризации' };
  if (!found) {
    return (
      <>
        <PageHeader title="Инвентаризация" back={back} />
        <Empty>Такого документа нет.</Empty>
      </>
    );
  }
  const name = (l: CountLine) => view.materials.find((m) => m.id === l.materialId)?.name ?? '';
  const inv: Inventory = { ...found, lines: [...found.lines].sort((a, b) => name(a).localeCompare(name(b)) || byExpiry(a, b)) };
  const warehouse = view.warehouses.find((w) => w.id === inv.warehouseId)?.name ?? '';
  const diff = inventoryDiff(inv, view.materials);
  const diffs = diff.short + diff.over;
  const writeoff = view.moves.find((m) => m.id === inv.writeoffId);
  const receipt = view.receipts.find((r) => r.id === inv.receiptId);
  const foundKop = unitsValue(inv.found, view.materials);
  const printSheet = () => print(<InventorySheet inv={inv} warehouse={warehouse} materials={view.materials} />);

  const facts: [string, string | undefined][] = [
    ['Склад', warehouse],
    ['Ответственный', inv.responsible],
    ['Создал', stamp({ at: inv.createdAt, by: inv.createdBy })],
    ['Провёл', inv.applied && stamp(inv.applied)],
    ['Комментарий', inv.comment],
  ];

  return (
    <>
      <PageHeader
        title={`Инвентаризация ${inv.number} от ${formatDate(inv.date)}`}
        back={back}
        meta={<Badge tone={INVENTORY_STATUS[inv.status].tone}>{INVENTORY_STATUS[inv.status].label}</Badge>}
        actions={
          <>
            {inv.status !== 'cancelled' && <Button onClick={printSheet}>{allCounted(inv.lines) ? 'Печать ведомости' : 'Печать бланка'}</Button>}
            {inv.status === 'draft' && (
              <Button variant="danger" onClick={() => setAsk('cancel')}>
                Отменить документ
              </Button>
            )}
          </>
        }
      />
      <div className={s.panel}>
        <dl className={d.facts}>
          {facts
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>
        {inv.cancelled && (
          <Callout tone="neutral">
            Отменена: {inv.cancelled.reason} ({stamp(inv.cancelled)}). Остатки не менялись.
          </Callout>
        )}

        {inv.status === 'draft' ? (
          <CountTable inv={inv} view={view} onApply={() => setAsk('apply')} />
        ) : inv.status === 'cancelled' ? null : (
          <>
            <div className={s.kpis}>
              <Kpi label="Партий посчитано" value={inv.lines.length} />
              <Kpi label="Не хватает, партий" value={diff.short} tone={diff.short > 0 ? 'warn' : undefined} />
              <Kpi label="Лишнее, партий" value={diff.over} tone={diff.over > 0 ? 'warn' : undefined} />
              {diff.shortKop !== undefined && <Kpi label="Недостача" value={formatKop(diff.shortKop)} />}
              {diff.overKop !== undefined && <Kpi label="Излишек" value={formatKop(diff.overKop)} />}
              {inv.found.length > 0 && <Kpi label="Новых партий" value={inv.found.length} tone="warn" />}
            </div>
            {(receipt || writeoff) && (
              <Callout tone="neutral">
                <span>
                  Остатки изменены документами:{' '}
                  {writeoff && (
                    <>
                      <Link to={`/materials/moves/${writeoff.id}`}>Списание {writeoff.number}</Link> (недостача: {writeoff.cause?.toLowerCase()})
                    </>
                  )}
                  {writeoff && receipt && ', '}
                  {receipt && <Link to={`/materials/supplies/${receipt.id}`}>Оприходование {receipt.number}</Link>}.
                </span>
              </Callout>
            )}
            {diffs > 0 && (
              <Segmented
                legend="Показать"
                value={only}
                onChange={setOnly}
                options={[
                  { value: 'all', label: `Все партии (${inv.lines.length})` },
                  { value: 'diff', label: `Только расхождения (${diffs})` },
                ]}
              />
            )}
            {inv.lines.length > 0 && <ResultTable inv={inv} view={view} rows={only === 'diff' && diffs > 0 ? inv.lines.filter((l) => lineDiff(l)) : inv.lines} />}
            <FoundBatches inv={inv} view={view} />
          </>
        )}
      </div>

      <Modal open={ask === 'apply' && allCounted(inv.lines)} title={`Провести ${inv.number}?`} onClose={() => setAsk(null)}>
        <p>
          {diffs === 0
            ? `По партиям из учёта расхождений нет.`
            : `Остатки склада «${warehouse}» станут равны подсчёту. Не хватает, партий: ${diff.short}${kopText(diff.shortKop)}. Лишнее, партий: ${diff.over}${kopText(diff.overKop)}.`}{' '}
          {inv.found.length > 0 && `Новых партий: ${inv.found.length}${kopText(foundKop)}. `}
          {diffs + inv.found.length > 0 && `Будет создано: ${[diff.short > 0 && 'списание недостачи', diff.over + inv.found.length > 0 && 'оприходование лишнего и найденного'].filter(Boolean).join(' и ')}. `}
          Отменить проведение нельзя, ошибку исправляет новая инвентаризация. Документы этого склада, проведённые раньше, отменить тоже будет нельзя.
        </p>
        {diff.short > 0 && (
          <SelectField label="Чем объясняется недостача *" value={cause} onChange={(e) => setCause(e.target.value)} hint="Попадёт в документ списания">
            <option value="">— выберите —</option>
            {SHORTAGE_CAUSES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </SelectField>
        )}
        <div className={s.formActions}>
          <Button
            variant="primary"
            disabled={apply.isPending || (diff.short > 0 && !cause)}
            onClick={() =>
              apply.mutate(diff.short > 0 ? cause : undefined, {
                onSuccess: () =>
                  toast.notify(
                    diffs + inv.found.length === 0 ? 'Инвентаризация проведена, всё сошлось.' : 'Инвентаризация проведена, остатки исправлены документами.',
                  ),
                onError: toast.fail,
                onSettled: () => setAsk(null),
              })
            }
          >
            Провести
          </Button>
          <Button variant="ghost" onClick={() => setAsk(null)}>
            Закрыть
          </Button>
        </div>
      </Modal>
      {ask === 'cancel' && (
        <ReasonModal title={`Отменить ${inv.number}?`} text="Остатки не изменятся. Документ останется в списке с причиной отмены." action="Отменить документ" onClose={() => setAsk(null)} run={cancel.mutateAsync} />
      )}
      {portal}
    </>
  );
}

function Diff({ line }: { line: CountLine }) {
  const diff = lineDiff(line) ?? 0;
  return diff === 0 ? <>—</> : <Badge tone={diff < 0 ? 'danger' : 'warn'}>{signed(diff)}</Badge>;
}

function LotName({ line, view }: { line: CountLine; view: MaterialsView }) {
  return (
    <>
      <span className={s.strong}>{view.materials.find((m) => m.id === line.materialId)?.name}</span>
      <span className={s.muted}>
        серия {line.lot || 'не указана'}
        {line.expiry ? `, до ${formatDate(line.expiry)}` : ', без срока'}
      </span>
    </>
  );
}

/**
 * Подсчёт. Каждая цифра сохраняется сразу после ввода: считать можно с перерывами и вдвоём.
 * Когда посчитано всё, рядом появляются учётный остаток и расхождение.
 */
function CountTable({ inv, view, onApply }: { inv: Inventory; view: MaterialsView; onApply: () => void }) {
  const toast = useToast();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const save = useOperationalMutation((c: { batchId: string; countedQty: number | null }) => api.saveInventoryCounts(inv.id, [c]));
  const [waiting, setWaiting] = useState(false);
  const [finding, setFinding] = useState(false);
  /** Цифра могла быть введена прямо перед «Провести»: сначала дожидаемся сохранения. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  /** Не сохранилось из-за обрыва связи: проводить по старой цифре нельзя. */
  const failed = useRef(new Set<string>());
  const stored = (l: CountLine) => (isCounted(l) ? String(l.countedQty) : '');
  const value = (l: CountLine) => typed[l.batchId] ?? stored(l);
  const bad = (l: CountLine) => value(l) !== '' && !/^\d+$/.test(value(l));
  const left = inv.lines.filter((l) => value(l) === '' || bad(l)).length;
  const full = allCounted(inv.lines);
  const empty = inv.lines.length + inv.found.length === 0;
  const recount = inv.lines.filter((l) => l.recount).length;

  const commit = (l: CountLine) => {
    const text = value(l);
    if (text === stored(l) || bad(l)) return;
    const run = save
      .mutateAsync({ batchId: l.batchId, countedQty: text === '' ? null : Number(text) })
      // Пока сохраняли, поле могли изменить ещё раз: новую цифру не теряем.
      .then(() => setTyped(({ [l.batchId]: now, ...rest }) => (now === text || now === undefined ? rest : { ...rest, [l.batchId]: now })));
    failed.current.delete(l.batchId);
    const settled = run.catch((e) => {
      failed.current.add(l.batchId);
      toast.fail(e);
    });
    saving.current = Promise.all([saving.current, settled]);
  };
  const submit = async () => {
    setWaiting(true);
    inv.lines.filter((l) => failed.current.has(l.batchId)).forEach(commit);
    await saving.current;
    setWaiting(false);
    if (failed.current.size === 0) onApply();
  };

  return (
    <>
      <Callout tone="neutral">
        {inv.lines.length === 0
          ? 'По учёту на этом складе пусто. Добавьте всё, что нашли на полках, в «Найдено сверх учёта».'
          : 'Пересчитайте каждую партию и впишите, сколько есть на самом деле. Если партии нет, поставьте 0. Если на полке лежит партия, которой нет в списке, добавьте её ниже. Учётный остаток и расхождения появятся, когда посчитаете всё. Пока считаете, не берите материалы с этого склада.'}
      </Callout>
      {recount > 0 && <Callout tone="warn">Партий, которые двигали после подсчёта: {recount}. Посчитайте их заново.</Callout>}
      {inv.lines.length > 0 && <Table caption="Подсчёт по партиям">
        <thead>
          <tr>
            <th>Материал и партия</th>
            <th>Единица</th>
            <th>По факту</th>
            {full && <th className={numClass}>По учёту</th>}
            {full && <th className={numClass}>Расхождение</th>}
          </tr>
        </thead>
        <tbody>
          {inv.lines.map((l) => {
            const m = view.materials.find((x) => x.id === l.materialId);
            return (
              <tr key={l.batchId}>
                <td>
                  <LotName line={l} view={view} />
                </td>
                <td>{m?.unit}</td>
                <td>
                  <input
                    className={`${controlClass} ${d.count}`}
                    inputMode="numeric"
                    aria-label={`По факту: ${m?.name}, серия ${l.lot || 'не указана'}`}
                    aria-invalid={bad(l) || undefined}
                    value={value(l)}
                    disabled={waiting}
                    onChange={(e) => setTyped((x) => ({ ...x, [l.batchId]: e.target.value.trim() }))}
                    onBlur={() => commit(l)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      const next = e.currentTarget.closest('tr')?.nextElementSibling?.querySelector('input');
                      if (next) next.focus();
                      else e.currentTarget.blur();
                    }}
                  />
                  {bad(l) && <span className={d.error}>Целое число от нуля</span>}
                  {l.recount && value(l) === '' && <span className={d.error}>Партию двигали: посчитайте заново</span>}
                </td>
                {full && <td className={numClass}>{l.expectedQty}</td>}
                {full && (
                  <td className={numClass}>
                    <Diff line={l} />
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </Table>}
      <FoundBatches inv={inv} view={view} onForm={setFinding} />
      <div className={s.formActions}>
        <Button variant="primary" disabled={left > 0 || waiting || finding || empty} onClick={submit}>
          Провести
        </Button>
        <span className={d.progress} role="status">
          {empty
            ? 'Добавьте хотя бы одну найденную партию.'
            : left > 0
              ? `Осталось посчитать: ${left} из ${inv.lines.length}. Цифры сохраняются сами.`
              : finding
                ? 'Сохраните найденную партию или закройте форму.'
                : `${full && inv.lines.length > 0 ? 'Все партии посчитаны, проверьте расхождения' : 'Все партии посчитаны'}. Цифры сохраняются сами.`}
        </span>
      </div>
    </>
  );
}

function ResultTable({ inv, view, rows }: { inv: Inventory; view: MaterialsView; rows: CountLine[] }) {
  const { can } = useSession();
  const manager = can('materials.cost.view');
  return (
    <Table caption={`Расхождения ${inv.number}`}>
      <thead>
        <tr>
          <th>Материал и партия</th>
          <th>Единица</th>
          <th className={numClass}>По учёту</th>
          <th className={numClass}>По факту</th>
          <th className={numClass}>Расхождение</th>
          {manager && <th className={numClass}>На сумму</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((l) => {
          const kop = lineDiffKop(l, view.materials);
          return (
            <tr key={l.batchId}>
              <td>
                <LotName line={l} view={view} />
              </td>
              <td>{view.materials.find((m) => m.id === l.materialId)?.unit}</td>
              <td className={numClass}>{l.expectedQty}</td>
              <td className={numClass}>{l.countedQty}</td>
              <td className={numClass}>
                <Diff line={l} />
              </td>
              {manager && <td className={numClass}>{kop ? formatKop(kop) : '—'}</td>}
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
