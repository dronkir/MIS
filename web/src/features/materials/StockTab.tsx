import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView, NewMaterial } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { batchesValue, kindOf, ORDER_KIND, stockRows, type Material, type OrderKind } from '../../domain/materials';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { Badge, Button, Card, Kpi, Modal, numClass, Segmented, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

export function StockTab({ view, onOrder }: { view: MaterialsView; onOrder: (lines: { materialId: string; packs: number }[]) => void }) {
  const { can } = useSession();
  const cost = can('materials.cost.view');
  const [kind, setKind] = useState<OrderKind>('material');
  const [warehouse, setWarehouse] = useState('all');
  const [form, setForm] = useState<'material' | 'warehouse' | null>(null);
  const [editing, setEditing] = useState<Material | null>(null);
  const warehouseId = warehouse === 'all' ? undefined : warehouse;
  const all = stockRows(view.materials, view.batches, view.orders, warehouseId);
  const rows = all.filter((r) => kindOf(r.material) === kind);
  // Имплантов мало, а открыта вкладка материалов: без цифры на переключателе этого не заметят.
  const lowOf = (k: OrderKind) => all.filter((r) => r.low && kindOf(r.material) === k).length;
  const toOrder = rows.filter((r) => r.suggestPacks > 0);
  const value = cost ? batchesValue(view.batches.filter((b) => (!warehouseId || b.warehouseId === warehouseId) && rows.some((r) => r.material.id === b.materialId)), view.materials) : undefined;
  const name = (id: string) => view.warehouses.find((w) => w.id === id)?.name ?? '—';

  return (
    <>
      <div className={s.toolbar}>
        <Segmented
          legend="Показать"
          value={kind}
          onChange={setKind}
          options={(Object.keys(ORDER_KIND) as OrderKind[]).map((k) => ({ value: k, label: lowOf(k) > 0 ? `${ORDER_KIND[k]} (мало: ${lowOf(k)})` : ORDER_KIND[k] }))}
        />
        <Segmented legend="Склад" value={warehouse} onChange={setWarehouse} options={[{ value: 'all', label: 'Все' }, ...view.warehouses.map((w) => ({ value: w.id, label: w.name }))]} />
        <div className={s.toolbarEnd}>
          <Button onClick={() => setForm('material')}>+ Материал</Button>
          <Button onClick={() => setForm('warehouse')}>+ Склад</Button>
          <Button variant="primary" disabled={toOrder.length === 0} onClick={() => onOrder(toOrder.map((r) => ({ materialId: r.material.id, packs: r.suggestPacks })))}>
            Заказать недостающее ({toOrder.length})
          </Button>
        </div>
      </div>
      {form === 'material' && <MaterialForm key={kind} view={view} kind={kind} onDone={() => setForm(null)} />}
      {form === 'warehouse' && <WarehouseForm onDone={() => setForm(null)} />}
      {editing && (
        <Modal open title="Изменить материал" onClose={() => setEditing(null)}>
          <MaterialForm view={view} kind={kindOf(editing)} material={editing} onDone={() => setEditing(null)} />
        </Modal>
      )}
      <div className={s.kpis}>
        <Kpi label="Ниже минимума" value={rows.filter((r) => r.low).length} tone={rows.some((r) => r.low) ? 'warn' : undefined} />
        {value !== undefined && <Kpi label="Стоимость остатков" value={formatKop(value)} />}
      </div>
      <Table caption="Остатки материалов">
        <thead>
          <tr>
            <th>Материал</th>
            <th className={numClass}>Остаток</th>
            <th className={numClass}>Минимум по клинике</th>
            <th className={numClass}>В заказах</th>
            {cost && <th className={numClass}>Цена упаковки</th>}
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
                {r.material.specs && <span className={s.muted}>{r.material.specs}</span>}
                {!warehouseId && r.byWarehouse.length > 1 && <span className={s.muted}>{r.byWarehouse.map((w) => `${name(w.warehouseId)}: ${w.qty}`).join(', ')}</span>}
              </td>
              <td className={numClass}>
                {r.qty} {r.material.unit}
              </td>
              <td className={numClass}>{r.material.minQty}</td>
              <td className={numClass}>{r.onOrder || '—'}</td>
              {cost && <td className={numClass}>{r.material.packPriceKop ? formatKop(r.material.packPriceKop) : 'цены нет'}</td>}
              <td>
                {r.low ? <Badge tone="warn">Мало: по клинике {r.clinicQty}</Badge> : <Badge tone="ok">{warehouseId ? 'По клинике достаточно' : 'Достаточно'}</Badge>}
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
function MaterialForm({ view, kind, material, onDone }: { view: MaterialsView; kind: OrderKind; material?: Material; onDone: () => void }) {
  const { can } = useSession();
  const cost = can('materials.cost.view');
  const toast = useToast();
  const [f, setF] = useState({
    name: material?.name ?? '',
    category: material?.category ?? (kind === 'implant' ? 'Имплантаты' : ''),
    specs: material?.specs ?? '',
    price: kopToInput(material?.packPriceKop ?? 0),
    implant: kind === 'implant',
    unit: material?.unit ?? 'шт.',
    packUnit: material?.packUnit ?? 'упаковка',
    packSize: String(material?.packSize ?? 1),
    minQty: String(material?.minQty ?? 0),
    medicine: material?.medicine ?? false,
  });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const save = useOperationalMutation((input: NewMaterial) => (material ? api.updateMaterial(material.id, input) : api.addMaterial(input)));
  const { price, ...input } = f;
  const submit = () =>
    save.mutate(
      { ...input, packSize: Number(f.packSize), minQty: Number(f.minQty), ...(cost && { packPriceKop: parseRub(price) }) },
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
        <TextField label="Характеристики" value={f.specs} onChange={(e) => set({ specs: e.target.value })} placeholder={f.implant ? 'Диаметр 4,0 мм, длина 10 мм' : 'Оттенок, размер, объём'} hint="Попадут в заказ поставщику. Другой размер заводите отдельным материалом" />
        <TextField label="Единица расхода *" disabled={Boolean(material)} value={f.unit} onChange={(e) => set({ unit: e.target.value })} hint="В ней считаем остаток: карп., пар, шт." />
        <TextField label="Упаковка *" disabled={Boolean(material)} value={f.packUnit} onChange={(e) => set({ packUnit: e.target.value })} />
        <TextField label="Единиц в упаковке *" disabled={Boolean(material)} type="number" min={1} value={f.packSize} onChange={(e) => set({ packSize: e.target.value })} />
        <TextField label="Минимум по клинике" type="number" min={0} value={f.minQty} onChange={(e) => set({ minQty: e.target.value })} />
        {cost && <TextField label="Цена упаковки, ₽" inputMode="decimal" value={f.price} onChange={(e) => set({ price: e.target.value })} hint="Подставляется в новые заказы и поступления" />}
      </div>
      <label>
        <input type="checkbox" checked={f.implant} onChange={(e) => set({ implant: e.target.checked })} /> Имплант или деталь к нему (заказывается отдельно)
      </label>
      <label>
        <input type="checkbox" checked={f.medicine} onChange={(e) => set({ medicine: e.target.checked })} /> Лекарственный препарат (напомним отметить выбытие в «Честном знаке»)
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
