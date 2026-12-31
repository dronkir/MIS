import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useFinance, useOperationalMutation } from '../../data/queries';
import { isOpenOrder, linesTotal, type Supply, unitsValue } from '../../domain/materials';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Button, Card, Empty, Modal, numClass, Segmented, SelectField, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';

export function SuppliesTab({ view, orderId }: { view: MaterialsView; orderId?: string }) {
  const { can } = useSession();
  const cost = can('materials.cost.view');
  // Сверка цен открывает оплату поставки, поэтому право финансовое.
  const manager = can('finance.manage');
  const [adding, setAdding] = useState(Boolean(orderId));
  const [kind, setKind] = useState<'supply' | 'receipt'>('supply');
  const unchecked = manager ? view.receipts.filter((r) => !r.pricesCheckedAt).length : 0;
  const switcher = (
    <Segmented
      legend="Показать"
      value={kind}
      onChange={setKind}
      options={[
        { value: 'supply', label: 'От поставщиков' },
        { value: 'receipt', label: unchecked > 0 ? `Оприходования (${unchecked} проверить цены)` : 'Оприходования' },
      ]}
    />
  );
  if (kind === 'receipt') {
    return (
      <>
        <div className={s.toolbar}>{switcher}</div>
        <ReceiptTable view={view} cost={cost} />
      </>
    );
  }
  return (
    <>
      <div className={s.toolbar}>
        {switcher}
        <span className={s.muted}>
          {manager ? 'Сверьте цены с накладной: после этого поставку можно оплатить в «Финансах».' : 'Впишите цены из накладной. Управляющая сверит их перед оплатой.'}
        </span>
        <div className={s.toolbarEnd}>
          <Button variant="primary" onClick={() => setAdding(true)} disabled={adding}>
            + Поступление
          </Button>
        </div>
      </div>
      {adding && <SupplyForm view={view} orderId={orderId} onDone={() => setAdding(false)} />}
      {view.supplies.length === 0 ? <Empty>Поступлений пока нет.</Empty> : <SupplyTable view={view} cost={cost} manager={manager} />}
    </>
  );
}

/** Оприходования вручную не создают: их заводит проведённая инвентаризация. */
function ReceiptTable({ view, cost }: { view: MaterialsView; cost: boolean }) {
  if (view.receipts.length === 0) return <Empty>Оприходований пока нет. Документ появится сам, когда проведут инвентаризацию с излишками или найденными материалами.</Empty>;
  return (
    <Table caption="Оприходования по инвентаризациям">
      <thead>
        <tr>
          <th>Документ</th>
          <th>Основание</th>
          <th>Склад</th>
          <th>Материалы</th>
          {cost && <th className={numClass}>Сумма</th>}
        </tr>
      </thead>
      <tbody>
        {view.receipts.map((r) => (
          <tr key={r.id}>
            <td>
              <Link to={`/materials/supplies/${r.id}`} className={s.strong}>
                {r.number}
              </Link>
              <span className={s.muted}>
                {formatDate(r.date)}, {r.createdBy}
              </span>
            </td>
            <td>
              <Link to={`/materials/inventory/${r.inventoryId}`}>Инвентаризация {view.inventories.find((i) => i.id === r.inventoryId)?.number}</Link>
            </td>
            <td>{view.warehouses.find((w) => w.id === r.warehouseId)?.name}</td>
            <td>
              <ul className={s.list}>
                {r.lines.map((l) => {
                  const m = view.materials.find((x) => x.id === l.materialId);
                  return (
                    <li key={l.id}>
                      {m?.name}: {l.qty} {m?.unit}
                    </li>
                  );
                })}
              </ul>
            </td>
            {cost && (
              <td className={numClass}>
                {formatKop(unitsValue(r.lines, view.materials) ?? 0)}
                <div>
                  <Badge tone={r.pricesCheckedAt ? 'ok' : 'warn'}>{r.pricesCheckedAt ? 'Цены проверены' : 'Цены не проверены'}</Badge>
                </div>
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function SupplyTable({ view, cost, manager }: { view: MaterialsView; cost: boolean; manager: boolean }) {
  const navigate = useNavigate();
  const [checking, setChecking] = useState<Supply | null>(null);
  const [cancelling, setCancelling] = useState<Supply | null>(null);
  const cancel = useOperationalMutation((a: { id: string; reason: string }) => api.cancelSupply(a.id, a.reason));
  const material = (id: string) => view.materials.find((m) => m.id === id);
  return (
    <>
      <Table caption="Поступления от поставщиков">
        <thead>
          <tr>
            <th>Поступление</th>
            <th>Поставщик и накладная</th>
            <th>Склад</th>
            <th>Материалы</th>
            {cost && <th className={numClass}>Сумма</th>}
            {cost && (
              <th>
                <span className="visually-hidden">Действия</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {view.supplies.map((p) => {
            const order = view.orders.find((o) => o.id === p.orderId);
            return (
              <tr key={p.id} className={p.cancelled ? s.cancelled : undefined}>
                <td>
                  {p.number}
                  <span className={s.muted}>
                    {formatDate(p.date)}, {p.createdBy}
                  </span>
                  {p.cancelled && <span className={s.muted}>Отменено: {p.cancelled.reason}</span>}
                </td>
                <td>
                  {p.supplier}
                  <span className={s.muted}>
                    накладная № {p.invoiceNo}
                    {order && `, заказ ${order.number}`}
                  </span>
                </td>
                <td>{view.warehouses.find((w) => w.id === p.warehouseId)?.name}</td>
                <td>
                  <ul className={s.list}>
                    {p.lines.map((l) => (
                      <li key={l.id}>
                        {material(l.materialId)?.name}: {l.packs} уп.
                        {l.specs && <span className={s.muted}>{l.specs}</span>}
                      </li>
                    ))}
                  </ul>
                </td>
                {cost && (
                  <td className={numClass}>
                    {formatKop(linesTotal(p.lines) ?? 0)}
                    <div>{!p.cancelled && <Badge tone={p.pricesCheckedAt ? 'ok' : 'warn'}>{p.pricesCheckedAt ? 'Цены сверены' : 'Цены не сверены'}</Badge>}</div>
                  </td>
                )}
                {cost && (
                  <td>
                    {!p.cancelled && !manager && !p.pricesCheckedAt && (
                      <div className={s.rowActions}>
                        <Button onClick={() => setChecking(p)} aria-label={`Изменить цены ${p.number}`}>
                          Изменить цены
                        </Button>
                      </div>
                    )}
                    {!p.cancelled && manager && (
                      <SupplyActions
                        supply={p}
                        onCheck={() => setChecking(p)}
                        onPay={() => navigate('/finance/expenses', { state: { paySupplyId: p.id } })}
                        onCancel={() => setCancelling(p)}
                      />
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </Table>
      {checking && <PricesModal supply={checking} confirm={manager} view={view} onClose={() => setChecking(null)} />}
      {cancelling && (
        <ReasonModal
          title={`Отменить поступление ${cancelling.number}?`}
          text="Товар уйдёт с остатков, заказ снова откроется. Нельзя, если товар уже перемещали или списывали."
          action="Отменить поступление"
          onClose={() => setCancelling(null)}
          run={(reason) => cancel.mutateAsync({ id: cancelling.id, reason })}
        />
      )}
    </>
  );
}

/** Только для управляющей: статус оплаты берётся из «Финансов». */
function SupplyActions({ supply, onCheck, onPay, onCancel }: { supply: Supply; onCheck: () => void; onPay: () => void; onCancel: () => void }) {
  const finance = useFinance();
  if (!finance.data) return null;
  const due = finance.data.payables.find((p) => p.supplyId === supply.id);
  if (!due) return null;
  // Прямую оплату сначала отменяют в «Финансах»; зачёт предоплаты снимается сам при правке цен или отмене.
  const partly = due.dueKop + due.offsetKop < due.totalKop;
  const paid = due.dueKop <= 0;
  return (
    <div className={s.rowActions}>
      {paid && <Badge tone="ok">Оплачено</Badge>}
      {due.checked && !paid && <Button onClick={onPay}>{partly ? 'Доплатить' : 'Оплатить'}</Button>}
      {!partly && <Button onClick={onCheck}>{due.checked ? 'Изменить цены' : 'Сверить цены'}</Button>}
      {!partly && (
        <Button variant="ghost" onClick={onCancel}>
          Отменить
        </Button>
      )}
    </div>
  );
}

/** Управляющая подтверждает цены и открывает оплату, ассистент только исправляет их. */
function PricesModal({ supply, confirm, view, onClose }: { supply: Supply; confirm: boolean; view: MaterialsView; onClose: () => void }) {
  const toast = useToast();
  const [prices, setPrices] = useState(() => Object.fromEntries(supply.lines.map((l) => [l.id, kopToInput(l.packPriceKop ?? 0)])));
  const check = useOperationalMutation((p: { lineId: string; packPriceKop: number }[]) => (confirm ? api.checkSupplyPrices(supply.id, p) : api.saveSupplyPrices(supply.id, p)));
  const lines = supply.lines.map((l) => ({ ...l, packPriceKop: parseRub(prices[l.id]) }));
  return (
    <Modal open title={`Цены по накладной № ${supply.invoiceNo}`} onClose={onClose}>
      <div className={s.lines}>
        {lines.map((l) => (
          <TextField
            key={l.id}
            label={`${view.materials.find((m) => m.id === l.materialId)?.name}, ${l.packs} уп.: цена упаковки, ₽`}
            inputMode="decimal"
            value={prices[l.id]}
            onChange={(e) => setPrices((x) => ({ ...x, [l.id]: e.target.value }))}
          />
        ))}
      </div>
      <p>
        Итого: <b>{formatKop(linesTotal(lines) ?? 0)}</b>. Сумма должна совпасть с накладной.
      </p>
      <div className={s.formActions}>
        <Button
          variant="primary"
          disabled={check.isPending || lines.some((l) => l.packPriceKop <= 0)}
          onClick={() =>
            check.mutate(
              lines.map((l) => ({ lineId: l.id, packPriceKop: l.packPriceKop })),
              {
                onSuccess: () => {
                  toast.notify(confirm ? 'Цены сверены, поставку можно оплатить.' : 'Цены сохранены.');
                  onClose();
                },
                onError: toast.fail,
              },
            )
          }
        >
          {confirm ? 'Цены совпадают с накладной' : 'Сохранить цены'}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}

type FormLine = { materialId: string; packs: string; price: string; specs: string };
const emptyLine: FormLine = { materialId: '', packs: '', price: '', specs: '' };

function SupplyForm({ view, orderId: initialOrder, onDone }: { view: MaterialsView; orderId?: string; onDone: () => void }) {
  const { today, can } = useSession();
  const toast = useToast();
  const cost = can('materials.cost.view');
  const material = (id: string) => view.materials.find((m) => m.id === id);
  const openOrders = view.orders.filter(isOpenOrder);
  const lineOf = (materialId: string, packs = '', priceKop = material(materialId)?.packPriceKop): FormLine => ({ materialId, packs, price: kopToInput(priceKop ?? 0), specs: material(materialId)?.specs ?? '' });
  const linesOf = (id: string): FormLine[] =>
    openOrders
      .find((o) => o.id === id)
      ?.lines.filter((l) => l.packs > l.receivedPacks)
      .map((l) => lineOf(l.materialId, String(l.packs - l.receivedPacks), l.packPriceKop || undefined)) ?? [emptyLine];
  const [orderId, setOrderId] = useState(initialOrder ?? '');
  const [supplier, setSupplier] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [date, setDate] = useState(today);
  const [warehouseId, setWarehouseId] = useState(view.warehouses[0].id);
  const [lines, setLines] = useState<FormLine[]>(() => linesOf(initialOrder ?? ''));
  const create = useOperationalMutation(api.createSupply);

  const order = openOrders.find((o) => o.id === orderId);
  const leftOf = (materialId: string) => order?.lines.filter((l) => l.materialId === materialId).reduce((n, l) => n + l.packs - l.receivedPacks, 0);
  const choices = order ? view.materials.filter((m) => (leftOf(m.id) ?? 0) > 0) : view.materials;
  const setLine = (i: number, patch: Partial<FormLine>) => setLines((l) => l.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const packsError = (l: FormLine) => {
    if (l.packs !== '' && !/^[1-9]\d*$/.test(l.packs)) return 'Целое число больше нуля';
    const left = l.materialId ? leftOf(l.materialId) : undefined;
    return left !== undefined && Number(l.packs) > left ? `По заказу осталось ${left}` : undefined;
  };
  const ready = (order || supplier.trim()) && invoiceNo.trim() && date && lines.length > 0 && lines.every((l) => l.materialId && l.packs !== '' && !packsError(l));
  const total = lines.reduce((n, l) => n + (Number(l.packs) || 0) * parseRub(l.price), 0);

  const submit = () =>
    create.mutate(
      {
        orderId: order?.id,
        supplier,
        invoiceNo,
        date,
        warehouseId,
        lines: lines.map((l) => ({ materialId: l.materialId, packs: Number(l.packs), specs: l.specs, ...(cost && l.price.trim() && { packPriceKop: parseRub(l.price) }) })),
      },
      {
        onSuccess: () => {
          toast.notify('Товар принят на склад.');
          onDone();
        },
        onError: toast.fail,
      },
    );

  return (
    <Card accent aria-labelledby="supply-form">
      <h2 id="supply-form">Приём товара</h2>
      <div className={s.grid}>
        <SelectField
          label="Заказ"
          value={orderId}
          onChange={(e) => {
            setOrderId(e.target.value);
            setLines(linesOf(e.target.value));
          }}
          hint="Необязательно. По заказу строки заполнятся сами"
        >
          <option value="">Без заказа</option>
          {openOrders.map((o) => (
            <option key={o.id} value={o.id}>
              {o.number}, {o.supplier}
            </option>
          ))}
        </SelectField>
        <TextField label="Поставщик *" value={order?.supplier ?? supplier} disabled={Boolean(order)} onChange={(e) => setSupplier(e.target.value)} list="supply-suppliers" />
        <datalist id="supply-suppliers">
          {view.suppliers.map((x) => (
            <option key={x} value={x} />
          ))}
        </datalist>
        <TextField label="Номер накладной *" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
        <TextField label="Дата *" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
        <SelectField label="На какой склад *" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
          {view.warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SelectField>
      </div>
      <div className={s.lines}>
        {lines.map((l, i) => {
          const m = material(l.materialId);
          const other = m?.specs && l.specs.trim() && l.specs.trim() !== m.specs;
          return (
            <div key={i} className={`${s.line} ${cost ? '' : s.lineOrder}`}>
              <SelectField label="Материал *" value={l.materialId} onChange={(e) => setLine(i, lineOf(e.target.value, l.packs, order?.lines.find((x) => x.materialId === e.target.value)?.packPriceKop || undefined))}>
                <option value="">— выберите —</option>
                {choices
                  .filter((x) => x.id === l.materialId || !lines.some((y) => y.materialId === x.id))
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                      {x.specs && `, ${x.specs}`}
                    </option>
                  ))}
              </SelectField>
              <TextField
                label="Характеристики"
                value={l.specs}
                onChange={(e) => setLine(i, { specs: e.target.value })}
                hint={other ? `В карточке: ${m.specs}. Если это другой размер, заведите отдельный материал, иначе остатки смешаются` : undefined}
              />
              <TextField label="Упаковок *" inputMode="numeric" value={l.packs} onChange={(e) => setLine(i, { packs: e.target.value.trim() })} hint={m && m.packSize > 1 ? `по ${m.packSize} ${m.unit}` : undefined} error={packsError(l)} />
              {cost && <TextField label="Цена упаковки, ₽" inputMode="decimal" value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} />}
              <Button variant="ghost" disabled={lines.length === 1} onClick={() => setLines((x) => x.filter((_, n) => n !== i))} aria-label={`Убрать строку ${i + 1}`}>
                Убрать
              </Button>
            </div>
          );
        })}
        <div>
          <Button onClick={() => setLines((l) => [...l, emptyLine])} disabled={lines.length >= choices.length}>
            + Строка
          </Button>
        </div>
      </div>
      {cost && total > 0 && (
        <p>
          Итого: <b>{formatKop(total)}</b>. Сумма должна совпасть с накладной.
        </p>
      )}
      <div className={s.formActions}>
        <Button variant="primary" onClick={submit} disabled={!ready || create.isPending}>
          Принять на склад
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
