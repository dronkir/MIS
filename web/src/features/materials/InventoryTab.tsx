import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { INVENTORY_STATUS, inventoryDiff, allCounted, isCounted, unitsValue, type Inventory } from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Button, Callout, Card, Empty, numClass, Segmented, SelectField, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

/** МАТ-07: список инвентаризаций. Сам подсчёт и проведение — внутри документа. */
export function InventoryTab({ view }: { view: MaterialsView }) {
  const { can } = useSession();
  const manager = can('materials.cost.view');
  const [warehouse, setWarehouse] = useState('all');
  const [adding, setAdding] = useState(false);
  const rows = view.inventories.filter((i) => warehouse === 'all' || i.warehouseId === warehouse);
  return (
    <>
      <div className={s.toolbar}>
        <Segmented legend="Склад" value={warehouse} onChange={setWarehouse} options={[{ value: 'all', label: 'Все' }, ...view.warehouses.map((w) => ({ value: w.id, label: w.name }))]} />
        <div className={s.toolbarEnd}>
          <Button variant="primary" onClick={() => setAdding(true)} disabled={adding}>
            + Инвентаризация
          </Button>
        </div>
      </div>
      {adding && <NewInventoryForm view={view} warehouseId={warehouse === 'all' ? undefined : warehouse} onClose={() => setAdding(false)} />}
      {rows.length === 0 ? (
        <Empty>Инвентаризаций пока не было.</Empty>
      ) : (
        <Table caption="Инвентаризации">
          <thead>
            <tr>
              <th>Документ</th>
              <th>Склад</th>
              <th>Ответственный</th>
              <th>Результат</th>
              {manager && <th className={numClass}>Недостача</th>}
              {manager && <th className={numClass}>Излишек и найденное</th>}
              <th>Статус</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => {
              const diff = inventoryDiff(i, view.materials);
              const extra = i.status === 'cancelled' ? 0 : (diff.overKop ?? 0) + (unitsValue(i.found, view.materials) ?? 0);
              return (
                <tr key={i.id} className={i.status === 'cancelled' ? s.cancelled : undefined}>
                  <td>
                    <Link to={`/materials/inventory/${i.id}`} className={s.strong}>
                      {i.number}
                    </Link>
                    <span className={s.muted}>{formatDate(i.date)}</span>
                  </td>
                  <td>{view.warehouses.find((w) => w.id === i.warehouseId)?.name}</td>
                  <td>{i.responsible}</td>
                  <td>{resultText(i, diff)}</td>
                  {manager && <td className={numClass}>{diff.shortKop ? formatKop(diff.shortKop) : '—'}</td>}
                  {manager && <td className={numClass}>{extra ? formatKop(extra) : '—'}</td>}
                  <td>
                    <Badge tone={INVENTORY_STATUS[i.status].tone}>{INVENTORY_STATUS[i.status].label}</Badge>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </>
  );
}

function resultText(i: Inventory, diff: { short: number; over: number }) {
  if (i.status === 'draft' && !allCounted(i.lines)) return `Посчитано ${i.lines.filter(isCounted).length} из ${i.lines.length}`;
  if (i.status === 'cancelled') return '—';
  const found = i.found.length > 0 && `найдено сверх учёта: ${i.found.length}`;
  if (diff.short + diff.over === 0) return found || 'Всё сошлось';
  const known = [diff.short > 0 && `не хватает: ${diff.short}`, diff.over > 0 && `лишнее: ${diff.over}`].filter(Boolean).join(', ') + ` (партий из ${i.lines.length})`;
  return found ? `${known}, ${found}` : known;
}

function NewInventoryForm({ view, warehouseId: initial, onClose }: { view: MaterialsView; warehouseId?: string; onClose: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [warehouseId, setWarehouseId] = useState(initial ?? '');
  const [responsibleId, setResponsibleId] = useState('');
  const [comment, setComment] = useState('');
  const key = useRef(crypto.randomUUID());
  const create = useOperationalMutation(api.createInventory);
  const open = view.inventories.find((i) => i.warehouseId === warehouseId && i.status === 'draft');
  const submit = () =>
    create.mutate({ warehouseId, responsibleId, comment, idempotencyKey: key.current }, { onSuccess: ({ id }) => navigate(`/materials/inventory/${id}`), onError: toast.fail });
  return (
    <Card accent aria-labelledby="inv-new">
      <h2 id="inv-new">Новая инвентаризация</h2>
      <div className={s.grid}>
        <SelectField label="Склад *" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
          <option value="">— выберите —</option>
          {view.warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="Ответственный *" value={responsibleId} onChange={(e) => setResponsibleId(e.target.value)} hint="Кто отвечает за этот склад и подпишет ведомость">
          <option value="">— выберите —</option>
          {view.responsibles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </SelectField>
        <TextField label="Комментарий" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Например: плановая, раз в месяц" />
      </div>
      {open && (
        <Callout tone="warn">
          <span>
            По этому складу уже открыта <Link to={`/materials/inventory/${open.id}`}>{open.number}</Link>. Сначала проведите или отмените её.
          </span>
        </Callout>
      )}
      <div className={s.formActions}>
        <Button variant="primary" disabled={!warehouseId || !responsibleId || Boolean(open) || create.isPending} onClick={submit}>
          Создать черновик
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
