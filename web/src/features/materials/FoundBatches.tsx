import { useEffect, useRef, useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { foundHints, isExpired, unitsValue, type Inventory } from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Button, Callout, Card, numClass, SelectField, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

/** Партии, которых нет в учёте склада. В черновике их добавляют и убирают, после проведения они только для чтения. */
export function FoundBatches({ inv, view, onForm }: { inv: Inventory; view: MaterialsView; onForm?: (open: boolean) => void }) {
  const { can, today } = useSession();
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
              + Найденная партия
            </Button>
          </div>
        )}
      </div>
      {adding && <FoundForm inv={inv} view={view} onClose={() => setAdding(false)} />}
      {inv.found.length === 0 ? (
        !adding && <span className={s.muted}>Если на полке есть партия, которой нет в списке, добавьте её. При проведении она встанет на учёт документом оприходования.</span>
      ) : (
        <Table caption="Найдено сверх учёта">
          <thead>
            <tr>
              <th>Материал и партия</th>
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
                    <span className={s.strong}>{m?.name}</span> {isExpired(f, today) && <Badge tone="danger">Срок истёк</Badge>}
                    <span className={s.muted}>
                      серия {f.lot || 'не указана'}
                      {f.expiry ? `, до ${formatDate(f.expiry)}` : ', без срока'}
                    </span>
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
                          aria-label={`Убрать найденную партию: ${m?.name}, серия ${f.lot || 'не указана'}`}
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
  const { today } = useSession();
  const toast = useToast();
  const [line, setLine] = useState({ materialId: '', qty: '', lot: '', expiry: '' });
  const key = useRef(crypto.randomUUID());
  const add = useOperationalMutation(() => api.addFoundBatch(inv.id, { ...line, qty: Number(line.qty), expiry: line.expiry || undefined, idempotencyKey: key.current }));
  const m = view.materials.find((x) => x.id === line.materialId);
  const star = m?.medicine ? ' *' : '';
  const badQty = line.qty !== '' && !/^[1-9]\d*$/.test(line.qty);
  const ready = m && line.qty !== '' && !badQty && (!m.medicine || (line.lot.trim() && line.expiry));
  const hints = foundHints(line, inv.warehouseId, view.batches, view.orders);
  const set = (patch: Partial<typeof line>) => setLine((x) => ({ ...x, ...patch }));

  return (
    <Card accent aria-labelledby="found-new">
      <h2 id="found-new">Найденная партия</h2>
      <div className={s.grid}>
        <SelectField label="Материал *" value={line.materialId} onChange={(e) => set({ materialId: e.target.value })} hint="Нет в списке? Сначала добавьте материал во вкладке «Склады»">
          <option value="">— выберите —</option>
          {view.materials.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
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
        <TextField label={`Серия${star}`} value={line.lot} onChange={(e) => set({ lot: e.target.value })} />
        <TextField label={`Годен до${star}`} type="date" value={line.expiry} onChange={(e) => set({ expiry: e.target.value })} />
      </div>
      {hints.otherWarehouseIds.length > 0 && (
        <Callout tone="warn">
          Эта серия числится на другом складе: {hints.otherWarehouseIds.map((id) => view.warehouses.find((w) => w.id === id)?.name).join(', ')}. Если партию принесли оттуда, оформите перемещение, иначе товар посчитается дважды.
        </Callout>
      )}
      {hints.orders.length > 0 && (
        <Callout tone="warn">Этот материал ещё ждём по заказу {hints.orders.join(', ')}. Если это та поставка, примите её в «Поступлениях» по накладной, а не как находку.</Callout>
      )}
      {isExpired({ expiry: line.expiry }, today) && <Callout tone="warn">Срок годности истёк. Партию можно поставить на учёт, но после проведения её нужно списать.</Callout>}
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
