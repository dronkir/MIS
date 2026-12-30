import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useFinance, useOperationalMutation } from '../../data/queries';
import { linesTotal, type Supply, unitsValue } from '../../domain/materials';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Button, Callout, Card, Empty, Modal, numClass, Segmented, SelectField, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';

export function SuppliesTab({ view, orderId }: { view: MaterialsView; orderId?: string }) {
  const { can } = useSession();
  const manager = can('materials.cost.view');
  const [adding, setAdding] = useState(Boolean(orderId));
  const [kind, setKind] = useState<'supply' | 'receipt'>('supply');
  const openOrders = view.orders.filter((o) => o.status === 'approved' || o.status === 'partial');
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
        <ReceiptTable view={view} manager={manager} />
      </>
    );
  }
  return (
    <>
      <div className={s.toolbar}>
        {switcher}
        <span className={s.muted}>
          {manager ? 'Сверьте цены с накладной: после этого поставку можно оплатить в «Финансах».' : openOrders.length ? 'Товар принимается по согласованному заказу.' : 'Принимать пока нечего: нет согласованных заказов.'}
        </span>
        <div className={s.toolbarEnd}>
          <Button variant="primary" onClick={() => setAdding(true)} disabled={adding || (!manager && openOrders.length === 0)}>
            + Поступление
          </Button>
        </div>
      </div>
      {adding && <SupplyForm view={view} orderId={orderId} onDone={() => setAdding(false)} />}
      {view.supplies.length === 0 ? <Empty>Поступлений пока нет.</Empty> : <SupplyTable view={view} manager={manager} />}
    </>
  );
}

/** Оприходования вручную не создают: их заводит проведённая инвентаризация. */
function ReceiptTable({ view, manager }: { view: MaterialsView; manager: boolean }) {
  if (view.receipts.length === 0) return <Empty>Оприходований пока нет. Документ появится сам, когда проведут инвентаризацию с излишками или найденными партиями.</Empty>;
  return (
    <Table caption="Оприходования по инвентаризациям">
      <thead>
        <tr>
          <th>Документ</th>
          <th>Основание</th>
          <th>Склад</th>
          <th>Материалы</th>
          {manager && <th className={numClass}>Сумма</th>}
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
            {manager && (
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

function SupplyTable({ view, manager }: { view: MaterialsView; manager: boolean }) {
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
            {manager && <th className={numClass}>Сумма</th>}
            {manager && (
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
                        <span className={s.muted}>
                          серия {l.lot || 'не указана'}
                          {l.expiry && `, до ${formatDate(l.expiry)}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </td>
                {manager && (
                  <td className={numClass}>
                    {formatKop(linesTotal(p.lines) ?? 0)}
                    <div>{!p.cancelled && <Badge tone={p.pricesCheckedAt ? 'ok' : 'warn'}>{p.pricesCheckedAt ? 'Цены сверены' : 'Цены не сверены'}</Badge>}</div>
                  </td>
                )}
                {manager && (
                  <td>
                    {!p.cancelled && (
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
      {checking && <PricesModal supply={checking} view={view} onClose={() => setChecking(null)} />}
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

function PricesModal({ supply, view, onClose }: { supply: Supply; view: MaterialsView; onClose: () => void }) {
  const toast = useToast();
  const [prices, setPrices] = useState(() => Object.fromEntries(supply.lines.map((l) => [l.id, kopToInput(l.packPriceKop ?? 0)])));
  const check = useOperationalMutation((p: { lineId: string; packPriceKop: number }[]) => api.checkSupplyPrices(supply.id, p));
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
                  toast.notify('Цены сверены, поставку можно оплатить.');
                  onClose();
                },
                onError: toast.fail,
              },
            )
          }
        >
          Цены совпадают с накладной
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}

type FormLine = { materialId: string; packs: string; lot: string; expiry: string };
const emptyLine: FormLine = { materialId: '', packs: '', lot: '', expiry: '' };

function SupplyForm({ view, orderId: initialOrder, onDone }: { view: MaterialsView; orderId?: string; onDone: () => void }) {
  const { today, can } = useSession();
  const toast = useToast();
  const manager = can('materials.cost.view');
  const openOrders = view.orders.filter((o) => o.status === 'approved' || o.status === 'partial');
  const linesOf = (id: string): FormLine[] =>
    openOrders
      .find((o) => o.id === id)
      ?.lines.filter((l) => l.packs > l.receivedPacks)
      .map((l) => ({ ...emptyLine, materialId: l.materialId, packs: String(l.packs - l.receivedPacks) })) ?? [emptyLine];
  const [orderId, setOrderId] = useState(initialOrder ?? '');
  const [supplier, setSupplier] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [date, setDate] = useState(today);
  const [warehouseId, setWarehouseId] = useState(view.warehouses[0].id);
  const [lines, setLines] = useState<FormLine[]>(() => linesOf(initialOrder ?? ''));
  const create = useOperationalMutation(api.createSupply);

  const order = openOrders.find((o) => o.id === orderId);
  const choices = order ? view.materials.filter((m) => order.lines.some((l) => l.materialId === m.id && l.packs > l.receivedPacks)) : view.materials;
  const setLine = (i: number, patch: Partial<FormLine>) => setLines((l) => l.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const ready = (order || (manager && supplier.trim())) && invoiceNo.trim() && date && lines.length > 0 && lines.every((l) => l.materialId && Number(l.packs) > 0);

  const submit = () =>
    create.mutate(
      {
        orderId: order?.id,
        supplier,
        invoiceNo,
        date,
        warehouseId,
        lines: lines.map((l) => ({ materialId: l.materialId, packs: Number(l.packs), lot: l.lot, expiry: l.expiry || undefined })),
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
          label={manager ? 'Заказ' : 'Заказ *'}
          value={orderId}
          onChange={(e) => {
            setOrderId(e.target.value);
            setLines(linesOf(e.target.value));
          }}
        >
          <option value="">{manager ? 'Без заказа' : '— выберите —'}</option>
          {openOrders.map((o) => (
            <option key={o.id} value={o.id}>
              {o.number}, {o.supplier}
            </option>
          ))}
        </SelectField>
        {!order && manager && <TextField label="Поставщик *" value={supplier} onChange={(e) => setSupplier(e.target.value)} />}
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
      {(order || manager) && (
        <div className={s.lines}>
          {lines.map((l, i) => {
            const m = view.materials.find((x) => x.id === l.materialId);
            const star = m?.medicine ? ' *' : '';
            return (
              <div key={i} className={s.line}>
                <SelectField label="Материал *" value={l.materialId} onChange={(e) => setLine(i, { materialId: e.target.value })}>
                  <option value="">— выберите —</option>
                  {choices.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </SelectField>
                <TextField label="Упаковок *" type="number" min={1} value={l.packs} onChange={(e) => setLine(i, { packs: e.target.value })} hint={m ? `по ${m.packSize} ${m.unit}` : undefined} />
                <TextField label={`Серия${star}`} value={l.lot} onChange={(e) => setLine(i, { lot: e.target.value })} />
                <TextField label={`Годен до${star}`} type="date" min={today} value={l.expiry} onChange={(e) => setLine(i, { expiry: e.target.value })} />
                <Button variant="ghost" disabled={lines.length === 1} onClick={() => setLines((x) => x.filter((_, n) => n !== i))} aria-label={`Убрать строку ${i + 1}`}>
                  Убрать
                </Button>
              </div>
            );
          })}
          <div>
            <Button onClick={() => setLines((l) => [...l, emptyLine])}>+ Строка</Button>
          </div>
          <Callout tone="neutral">Если пришли разные серии одного материала, добавьте отдельную строку на каждую серию.</Callout>
        </div>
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
