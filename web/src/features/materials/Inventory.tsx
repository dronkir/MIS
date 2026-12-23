import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { byExpiry, INVENTORY_STATUS, inventoryDiffKop, type Inventory } from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Button, Callout, Card, Empty, numClass, SelectField, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';

/** Подсчёт склада. Учётный остаток в форме не показываем, чтобы считали товар, а не переписывали цифру. */
export function InventoryForm({ view, warehouseId: initial, onDone }: { view: MaterialsView; warehouseId?: string; onDone: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const [warehouseId, setWarehouseId] = useState(initial ?? view.warehouses[0].id);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const create = useOperationalMutation((a: { warehouseId: string; counts: { batchId: string; countedQty: number }[] }) => api.createInventory(a.warehouseId, a.counts));
  const material = (id: string) => view.materials.find((m) => m.id === id);
  const batches = view.batches.filter((b) => b.warehouseId === warehouseId).sort((a, b) => (material(a.materialId)?.name ?? '').localeCompare(material(b.materialId)?.name ?? '') || byExpiry(a, b));
  const filled = batches.length > 0 && batches.every((b) => (counts[b.id] ?? '') !== '');
  const own = can('materials.cost.view');

  const submit = () =>
    create.mutate(
      { warehouseId, counts: batches.map((b) => ({ batchId: b.id, countedQty: Number(counts[b.id]) })) },
      {
        onSuccess: () => {
          toast.notify(own ? 'Инвентаризация проведена, остатки исправлены.' : 'Подсчёт отправлен управляющей на проверку.');
          onDone();
        },
        onError: toast.fail,
      },
    );

  return (
    <Card accent aria-labelledby="inv-form">
      <h2 id="inv-form">Инвентаризация</h2>
      <div className={s.grid}>
        <SelectField
          label="Склад *"
          value={warehouseId}
          onChange={(e) => {
            setWarehouseId(e.target.value);
            setCounts({});
          }}
        >
          {view.warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SelectField>
      </div>
      {batches.length === 0 ? (
        <Callout tone="neutral">На этом складе нет остатков.</Callout>
      ) : (
        <>
          <Callout tone="neutral">Пересчитайте каждую партию и впишите, сколько есть на самом деле. Если партии нет, поставьте 0.{!own && ' Остатки изменятся после проверки управляющей.'}</Callout>
          <div className={s.grid}>
            {batches.map((b) => (
              <TextField
                key={b.id}
                label={`${material(b.materialId)?.name}, ${material(b.materialId)?.unit}`}
                hint={`Серия ${b.lot || 'не указана'}${b.expiry ? `, до ${formatDate(b.expiry)}` : ''}`}
                type="number"
                min={0}
                value={counts[b.id] ?? ''}
                onChange={(e) => setCounts((x) => ({ ...x, [b.id]: e.target.value }))}
              />
            ))}
          </div>
        </>
      )}
      <div className={s.formActions}>
        <Button variant="primary" disabled={!filled || create.isPending} onClick={submit}>
          {own ? 'Провести' : 'Отправить на проверку'}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}

export function InventoryTable({ view, rows }: { view: MaterialsView; rows: Inventory[] }) {
  const { can } = useSession();
  const toast = useToast();
  const manager = can('materials.cost.view');
  const [rejecting, setRejecting] = useState<Inventory | null>(null);
  const decide = useOperationalMutation((a: { id: string; approve: boolean; reason?: string }) => api.decideInventory(a.id, a.approve, a.reason));
  const material = (id: string) => view.materials.find((m) => m.id === id);
  if (rows.length === 0) return <Empty>Инвентаризаций пока не было.</Empty>;
  return (
    <>
      <Table caption="Инвентаризации">
        <thead>
          <tr>
            <th>Дата</th>
            <th>Склад</th>
            <th>Расхождения</th>
            {manager && <th className={numClass}>На сумму</th>}
            <th>Статус</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => {
            const diffs = i.lines.filter((l) => l.countedQty !== l.expectedQty);
            const diffKop = inventoryDiffKop(i, view.materials);
            return (
              <tr key={i.id}>
                <td>
                  {formatDate(i.date)}
                  <span className={s.muted}>
                    {i.number}, {i.createdBy}
                  </span>
                </td>
                <td>{view.warehouses.find((w) => w.id === i.warehouseId)?.name}</td>
                <td>
                  {diffs.length === 0 ? (
                    'Нет, всё сошлось'
                  ) : (
                    <ul className={s.list}>
                      {diffs.map((l) => (
                        <li key={l.batchId}>
                          {material(l.materialId)?.name}: {l.countedQty < l.expectedQty ? 'не хватает' : 'лишних'} {Math.abs(l.countedQty - l.expectedQty)} {material(l.materialId)?.unit}
                          <span className={s.muted}>
                            числилось {l.expectedQty}, нашли {l.countedQty}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                {manager && <td className={numClass}>{diffKop === undefined ? '—' : formatKop(diffKop)}</td>}
                <td>
                  <Badge tone={INVENTORY_STATUS[i.status].tone}>{INVENTORY_STATUS[i.status].label}</Badge>
                  {i.reason && <span className={s.muted}>{i.reason}</span>}
                </td>
                <td>
                  {manager && i.status === 'review' && (
                    <div className={s.rowActions}>
                      <Button
                        variant="primary"
                        disabled={decide.isPending}
                        onClick={() => decide.mutate({ id: i.id, approve: true }, { onSuccess: () => toast.notify('Инвентаризация проведена, остатки исправлены.'), onError: toast.fail })}
                      >
                        Провести
                      </Button>
                      <Button onClick={() => setRejecting(i)}>Отклонить</Button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      {rejecting && (
        <ReasonModal
          title={`Отклонить ${rejecting.number}?`}
          text="Остатки не изменятся, склад нужно будет пересчитать."
          action="Отклонить"
          onClose={() => setRejecting(null)}
          run={(reason) => decide.mutateAsync({ id: rejecting.id, approve: false, reason })}
        />
      )}
    </>
  );
}
