import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView, NewMaterial } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { batchesValue, isExpired, stockRows, type Material } from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Button, Card, Kpi, Modal, numClass, Segmented, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { InventoryForm, InventoryTable } from './Inventory';
import { MoveForm } from './MoveForm';

export function StockTab({ view, onOrder }: { view: MaterialsView; onOrder: (lines: { materialId: string; packs: number }[]) => void }) {
  const { today, can } = useSession();
  const [warehouse, setWarehouse] = useState('all');
  const [form, setForm] = useState<'material' | 'warehouse' | 'writeoff' | 'inventory' | null>(null);
  const [editing, setEditing] = useState<Material | null>(null);
  const pending = view.inventories.filter((i) => i.status === 'review');
  const warehouseId = warehouse === 'all' ? undefined : warehouse;
  const rows = stockRows(view.materials, view.batches, view.orders, today, warehouseId);
  const toOrder = rows.filter((r) => r.suggestPacks > 0);
  const value = can('materials.cost.view') ? batchesValue(view.batches.filter((b) => !warehouseId || b.warehouseId === warehouseId), view.materials) : undefined;
  const name = (id: string) => view.warehouses.find((w) => w.id === id)?.name ?? '—';

  return (
    <>
      <div className={s.toolbar}>
        <Segmented legend="Склад" value={warehouse} onChange={setWarehouse} options={[{ value: 'all', label: 'Все' }, ...view.warehouses.map((w) => ({ value: w.id, label: w.name }))]} />
        <div className={s.toolbarEnd}>
          <Button onClick={() => setForm('writeoff')}>Списать</Button>
          <Button onClick={() => setForm('inventory')}>Инвентаризация</Button>
          <Button onClick={() => setForm('material')}>+ Материал</Button>
          <Button onClick={() => setForm('warehouse')}>+ Склад</Button>
          <Button variant="primary" disabled={toOrder.length === 0} onClick={() => onOrder(toOrder.map((r) => ({ materialId: r.material.id, packs: r.suggestPacks })))}>
            Заказать недостающее ({toOrder.length})
          </Button>
        </div>
      </div>
      {form === 'material' && <MaterialForm view={view} onDone={() => setForm(null)} />}
      {form === 'warehouse' && <WarehouseForm onDone={() => setForm(null)} />}
      {form === 'writeoff' && <MoveForm key={warehouse} kind="writeoff" view={view} fromId={warehouseId} onDone={() => setForm(null)} />}
      {form === 'inventory' && <InventoryForm key={`inv-${warehouse}`} view={view} warehouseId={warehouseId} onDone={() => setForm(null)} />}
      {editing && (
        <Modal open title="Изменить материал" onClose={() => setEditing(null)}>
          <MaterialForm view={view} material={editing} onDone={() => setEditing(null)} />
        </Modal>
      )}
      {pending.length > 0 && (
        <Card aria-labelledby="inv-pending">
          <h2 id="inv-pending">Инвентаризации на проверке</h2>
          <InventoryTable view={view} rows={pending} />
        </Card>
      )}
      <div className={s.kpis}>
        <Kpi label="Ниже минимума" value={rows.filter((r) => r.low).length} tone={rows.some((r) => r.low) ? 'warn' : undefined} />
        <Kpi label="С истёкшим сроком" value={rows.filter((r) => r.expiredQty > 0).length} tone={rows.some((r) => r.expiredQty > 0) ? 'warn' : undefined} />
        {value !== undefined && <Kpi label="Стоимость остатков" value={formatKop(value)} />}
      </div>
      <Table caption="Остатки материалов">
        <thead>
          <tr>
            <th>Материал</th>
            <th className={numClass}>Остаток</th>
            <th className={numClass}>Минимум по клинике</th>
            <th className={numClass}>В заказах</th>
            <th>Ближайший срок</th>
            <th>Состояние</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.material.id}>
              <td>
                <span className={s.strong}>{r.material.name}</span>
                <span className={s.muted}>{r.material.category}</span>
                {r.batches.length > 0 && (
                  <details className={s.lots}>
                    <summary>Партии ({r.batches.length})</summary>
                    <ul className={s.list}>
                      {r.batches.map((b) => (
                        <li key={b.id}>
                          {name(b.warehouseId)}: {b.qty} {r.material.unit}, серия {b.lot || 'не указана'}, {b.expiry ? `годен до ${formatDate(b.expiry)}` : 'без срока'}
                          {isExpired(b, today) && ' (просрочен)'}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </td>
              <td className={numClass}>
                {r.qty} {r.material.unit}
              </td>
              <td className={numClass}>{r.material.minQty}</td>
              <td className={numClass}>{r.onOrder || '—'}</td>
              <td>{r.nearestExpiry ? formatDate(r.nearestExpiry) : '—'}</td>
              <td>
                {r.low && <Badge tone="warn">Мало: по клинике {r.clinicQty}</Badge>} {r.expiredQty > 0 && <Badge tone="danger">Просрочено: {r.expiredQty}</Badge>}
                {!r.low && r.expiredQty === 0 && <Badge tone="ok">{warehouseId ? 'По клинике достаточно' : 'Достаточно'}</Badge>}
              </td>
              <td>
                <Button variant="ghost" onClick={() => setEditing(r.material)} aria-label={`Изменить: ${r.material.name}`}>
                  Изменить
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}

function WarehouseForm({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const add = useOperationalMutation(api.addWarehouse);
  return (
    <Card aria-labelledby="wh-form">
      <h2 id="wh-form">Новый склад</h2>
      <div className={s.grid}>
        <TextField label="Название *" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например: стерилизационная" />
      </div>
      <div className={s.formActions}>
        <Button variant="primary" disabled={!name.trim() || add.isPending} onClick={() => add.mutate(name, { onSuccess: onDone, onError: toast.fail })}>
          Добавить
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}

/** Новый материал или правка существующего. Единицу и упаковку после создания менять нельзя: по ним посчитаны остатки. */
function MaterialForm({ view, material, onDone }: { view: MaterialsView; material?: Material; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    name: material?.name ?? '',
    category: material?.category ?? '',
    unit: material?.unit ?? 'шт.',
    packUnit: material?.packUnit ?? 'упаковка',
    packSize: String(material?.packSize ?? 1),
    minQty: String(material?.minQty ?? 0),
    medicine: material?.medicine ?? false,
  });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const save = useOperationalMutation((input: NewMaterial) => (material ? api.updateMaterial(material.id, input) : api.addMaterial(input)));
  const submit = () =>
    save.mutate(
      { ...f, packSize: Number(f.packSize), minQty: Number(f.minQty) },
      {
        onSuccess: () => {
          toast.notify(material ? 'Материал изменён.' : 'Материал добавлен в справочник.');
          onDone();
        },
        onError: toast.fail,
      },
    );
  return (
    <Card aria-label={material ? 'Материал' : 'Новый материал'}>
      {!material && <h2>Новый материал</h2>}
      <div className={s.grid}>
        <TextField label="Название *" value={f.name} onChange={(e) => set({ name: e.target.value })} />
        <TextField label="Группа *" value={f.category} onChange={(e) => set({ category: e.target.value })} list="mat-categories" />
        <datalist id="mat-categories">
          {[...new Set(view.materials.map((m) => m.category))].map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <TextField label="Единица расхода *" disabled={Boolean(material)} value={f.unit} onChange={(e) => set({ unit: e.target.value })} hint="В ней считаем остаток: карп., пар, шт." />
        <TextField label="Упаковка *" disabled={Boolean(material)} value={f.packUnit} onChange={(e) => set({ packUnit: e.target.value })} />
        <TextField label="Единиц в упаковке *" disabled={Boolean(material)} type="number" min={1} value={f.packSize} onChange={(e) => set({ packSize: e.target.value })} />
        <TextField label="Минимум по клинике" type="number" min={0} value={f.minQty} onChange={(e) => set({ minQty: e.target.value })} />
      </div>
      <label>
        <input type="checkbox" checked={f.medicine} onChange={(e) => set({ medicine: e.target.checked })} /> Лекарственный препарат (серия и срок обязательны)
      </label>
      <div className={s.formActions}>
        <Button variant="primary" disabled={!f.name.trim() || !f.category.trim() || save.isPending} onClick={submit}>
          {material ? 'Сохранить' : 'Добавить'}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
