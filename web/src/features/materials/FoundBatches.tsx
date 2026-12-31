import { useEffect, useRef, useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { foundHints, unitsValue, type Inventory } from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { Button, Callout, Card, numClass, SelectField, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

/** Материалы, которых нет в учёте склада. В черновике их добавляют и убирают, после проведения они только для чтения. */
export function FoundBatches({ inv, view, onForm }: { inv: Inventory; view: MaterialsView; onForm?: (open: boolean) => void }) {
  const { can } = useSession();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const remove = useOperationalMutation((foundId: string) => api.removeFoundBatch(inv.id, foundId));
  const draft = inv.status === 'draft';
  const manager = can('materials.cost.view');
  useEffect(() => onForm?.(adding), [adding, onForm]);
  if (!draft && inv.found.length === 0) return null;

  return (
    <>
      <div className={s.toolbar}>
        <h2>Найдено сверх учёта</h2>
        {draft && (
          <div className={s.toolbarEnd}>
            <Button onClick={() => setAdding(true)} disabled={adding}>
              + Найденный материал
            </Button>
          </div>
        )}
      </div>
      {adding && <FoundForm inv={inv} view={view} onClose={() => setAdding(false)} />}
      {inv.found.length === 0 ? (
        !adding && <span className={s.muted}>Если на полке есть то, чего нет в списке, добавьте. При проведении оно встанет на учёт документом оприходования.</span>
      ) : (
        <Table caption="Найдено сверх учёта">
          <thead>
            <tr>
              <th>Материал</th>
              <th>Единица</th>
              <th className={numClass}>Количество</th>
              {manager && <th className={numClass}>На сумму</th>}
              {draft && (
                <th>
                  <span className="visually-hidden">Действия</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {inv.found.map((f) => {
              const m = view.materials.find((x) => x.id === f.materialId);
              const kop = unitsValue([f], view.materials);
              return (
                <tr key={f.id}>
                  <td>
                    <span className={s.strong}>{m?.name}</span>
                    {m?.specs && <span className={s.muted}>{m.specs}</span>}
                  </td>
                  <td>{m?.unit}</td>
                  <td className={numClass}>{f.qty}</td>
                  {manager && <td className={numClass}>{kop ? formatKop(kop) : 'цены нет'}</td>}
                  {draft && (
                    <td>
                      <div className={s.rowActions}>
                        <Button
                          variant="ghost"
                          disabled={remove.isPending}
                          aria-label={`Убрать найденное: ${m?.name}`}
                          onClick={() => remove.mutate(f.id, { onError: toast.fail })}
                        >
                          Убрать
                        </Button>
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </>
  );
}

function FoundForm({ inv, view, onClose }: { inv: Inventory; view: MaterialsView; onClose: () => void }) {
  const toast = useToast();
  const [line, setLine] = useState({ materialId: '', qty: '' });
  const key = useRef(crypto.randomUUID());
  const add = useOperationalMutation(() => api.addFoundBatch(inv.id, { ...line, qty: Number(line.qty), idempotencyKey: key.current }));
  const m = view.materials.find((x) => x.id === line.materialId);
  const badQty = line.qty !== '' && !/^[1-9]\d*$/.test(line.qty);
  const ready = m && line.qty !== '' && !badQty;
  const hints = foundHints(line.materialId, inv.warehouseId, view.batches, view.orders);
  // Материал из списка подсчёта — не находка: его количество вписывают в его строку.
  const choices = view.materials.filter((x) => ![...inv.lines, ...inv.found].some((l) => l.materialId === x.id));
  const set = (patch: Partial<typeof line>) => setLine((x) => ({ ...x, ...patch }));

  return (
    <Card accent aria-labelledby="found-new">
      <h2 id="found-new">Найденный материал</h2>
      <div className={s.grid}>
        <SelectField label="Материал *" value={line.materialId} onChange={(e) => set({ materialId: e.target.value })} hint="Нет в списке? Сначала добавьте материал во вкладке «Склады»">
          <option value="">— выберите —</option>
          {choices.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
              {x.specs && `, ${x.specs}`}
            </option>
          ))}
        </SelectField>
        <TextField
          label={m ? `Количество, ${m.unit} *` : 'Количество *'}
          inputMode="numeric"
          value={line.qty}
          onChange={(e) => set({ qty: e.target.value.trim() })}
          error={badQty ? 'Целое число больше нуля' : undefined}
          hint={m && m.packSize > 1 ? `Не в упаковках: в одной ${m.packSize} ${m.unit}` : undefined}
        />
      </div>
      {hints.otherWarehouseIds.length > 0 && (
        <Callout tone="warn">
          Этот материал числится на другом складе: {hints.otherWarehouseIds.map((id) => view.warehouses.find((w) => w.id === id)?.name).join(', ')}. Если его принесли оттуда, оформите перемещение, иначе товар посчитается дважды.
        </Callout>
      )}
      {hints.orders.length > 0 && (
        <Callout tone="warn">Этот материал ещё ждём по заказу {hints.orders.join(', ')}. Если это та поставка, примите её в «Поступлениях» по накладной, а не как находку.</Callout>
      )}
      <div className={s.formActions}>
        <Button variant="primary" disabled={!ready || add.isPending} onClick={() => add.mutate(undefined, { onSuccess: onClose, onError: toast.fail })}>
          Добавить
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
