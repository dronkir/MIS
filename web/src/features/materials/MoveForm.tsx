import { useRef, useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { availableFor, sumQty, WRITEOFF_REASONS, type StockMoveKind } from '../../domain/materials';
import { Button, Callout, Card, SelectField, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

/** Перемещение между складами или списание. Партии система берёт сама: первой уходит та, что раньше истекает. */
export function MoveForm({ kind, view, fromId: initialFrom, onDone }: { kind: StockMoveKind; view: MaterialsView; fromId?: string; onDone: () => void }) {
  const { today } = useSession();
  const toast = useToast();
  const [fromId, setFromId] = useState(initialFrom ?? view.warehouses[0].id);
  const [toId, setToId] = useState('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState([{ materialId: '', qty: '' }]);
  // Один ключ на форму: двойной клик или повтор после сбоя не спишет товар дважды.
  const key = useRef(crypto.randomUUID());
  const create = useOperationalMutation(api.createStockMove);

  const free = (materialId: string) => sumQty(availableFor(view.batches, fromId, materialId, today, kind, reason));
  const options = view.materials.filter((m) => free(m.id) > 0);
  const setLine = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((l) => l.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const tooMuch = (l: (typeof lines)[number]) => Boolean(l.materialId) && Number(l.qty) > free(l.materialId);
  const ready = (kind === 'transfer' ? toId && toId !== fromId : reason) && lines.every((l) => l.materialId && Number(l.qty) > 0 && !tooMuch(l));
  const hasMedicine = lines.some((l) => view.materials.find((m) => m.id === l.materialId)?.medicine);
  // Смена склада или причины меняет набор доступных партий: старый выбор может стать неверным.
  const reset = () => setLines([{ materialId: '', qty: '' }]);

  const submit = () =>
    create.mutate(
      { kind, fromId, toId: toId || undefined, reason: reason || undefined, lines: lines.map((l) => ({ materialId: l.materialId, qty: Number(l.qty) })), idempotencyKey: key.current },
      {
        onSuccess: () => {
          toast.notify(kind === 'transfer' ? 'Материалы перемещены.' : 'Материалы списаны.');
          onDone();
        },
        onError: toast.fail,
      },
    );

  return (
    <Card accent aria-labelledby="move-form">
      <h2 id="move-form">{kind === 'transfer' ? 'Новое перемещение' : 'Списание материалов'}</h2>
      <div className={s.grid}>
        <SelectField
          label="С какого склада *"
          value={fromId}
          onChange={(e) => {
            setFromId(e.target.value);
            reset();
          }}
        >
          {view.warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SelectField>
        {kind === 'transfer' ? (
          <SelectField label="На какой склад *" value={toId} onChange={(e) => setToId(e.target.value)}>
            <option value="">— выберите —</option>
            {view.warehouses
              .filter((w) => w.id !== fromId)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
          </SelectField>
        ) : (
          <SelectField
            label="Причина *"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              reset();
            }}
          >
            <option value="">— выберите —</option>
            {WRITEOFF_REASONS.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </SelectField>
        )}
      </div>
      {(kind === 'transfer' || reason) && (
        <div className={s.lines}>
          {options.length === 0 && <Callout tone="neutral">На этом складе нет подходящих материалов.</Callout>}
          {lines.map((l, i) => {
            const m = view.materials.find((x) => x.id === l.materialId);
            return (
              <div key={i} className={`${s.line} ${s.lineShort}`}>
                <SelectField label="Материал *" value={l.materialId} onChange={(e) => setLine(i, { materialId: e.target.value })}>
                  <option value="">— выберите —</option>
                  {options
                    .filter((o) => o.id === l.materialId || !lines.some((x) => x.materialId === o.id))
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                </SelectField>
                <TextField
                  label={`Количество${m ? `, ${m.unit}` : ''} *`}
                  type="number"
                  min={1}
                  value={l.qty}
                  onChange={(e) => setLine(i, { qty: e.target.value })}
                  hint={m ? `Доступно: ${free(m.id)}` : undefined}
                  error={tooMuch(l) ? 'Больше, чем есть' : undefined}
                />
                <Button variant="ghost" disabled={lines.length === 1} onClick={() => setLines((x) => x.filter((_, n) => n !== i))} aria-label={`Убрать строку ${i + 1}`}>
                  Убрать
                </Button>
              </div>
            );
          })}
          <div>
            <Button onClick={() => setLines((l) => [...l, { materialId: '', qty: '' }])} disabled={lines.length >= options.length}>
              + Строка
            </Button>
          </div>
        </div>
      )}
      {hasMedicine && <Callout tone="warn">В документе есть лекарства: их выбытие отдельно отметьте в МДЛП («Честный знак»). МиниМис туда данные не передаёт.</Callout>}
      <div className={s.formActions}>
        <Button variant="primary" onClick={submit} disabled={!ready || create.isPending}>
          {kind === 'transfer' ? 'Переместить' : 'Списать'}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
