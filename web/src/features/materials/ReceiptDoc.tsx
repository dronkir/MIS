import { useState } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { isExpired, unitsValue, type StockReceipt } from '../../domain/materials';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Button, Callout, Empty, Modal, numClass, PageHeader, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import d from './InventoryDoc.module.css';

/** Оприходование излишков и найденного. Создаёт его проведённая инвентаризация; управляющая проверяет только цены новых партий. */
export function ReceiptDoc({ view, id }: { view: MaterialsView; id: string }) {
  const { can, today } = useSession();
  const manager = can('materials.cost.view');
  const [pricing, setPricing] = useState(false);
  const back = { to: '/materials/supplies', label: 'Поступления' };
  const doc = view.receipts.find((r) => r.id === id);
  if (!doc) {
    return (
      <>
        <PageHeader title="Оприходование" back={back} />
        <Empty>Такого документа нет.</Empty>
      </>
    );
  }
  const found = doc.lines.filter((l) => !l.batchId);
  const material = (materialId: string) => view.materials.find((m) => m.id === materialId);
  return (
    <>
      <PageHeader
        title={`Оприходование ${doc.number} от ${formatDate(doc.date)}`}
        back={back}
        meta={manager && <Badge tone={doc.pricesCheckedAt ? 'ok' : 'warn'}>{doc.pricesCheckedAt ? 'Цены проверены' : 'Цены не проверены'}</Badge>}
        actions={manager && found.length > 0 && <Button onClick={() => setPricing(true)}>{doc.pricesCheckedAt ? 'Изменить цены' : 'Проверить цены'}</Button>}
      />
      <div className={s.panel}>
        <dl className={d.facts}>
          <div>
            <dt>Склад</dt>
            <dd>{view.warehouses.find((w) => w.id === doc.warehouseId)?.name}</dd>
          </div>
          <div>
            <dt>Основание</dt>
            <dd>
              <Link to={`/materials/inventory/${doc.inventoryId}`}>Инвентаризация {view.inventories.find((i) => i.id === doc.inventoryId)?.number}</Link>
            </dd>
          </div>
          <div>
            <dt>Провёл</dt>
            <dd>{doc.createdBy}</dd>
          </div>
        </dl>
        {manager && !doc.pricesCheckedAt && <Callout tone="warn">Цены новых партий подставлены по последней поставке. Проверьте их: по ним считается стоимость остатка и расхода.</Callout>}
        <Table caption={`Партии ${doc.number}`}>
          <thead>
            <tr>
              <th>Материал и партия</th>
              <th>Что нашли</th>
              <th>Единица</th>
              <th className={numClass}>Количество</th>
              {manager && <th className={numClass}>Цена упаковки</th>}
              {manager && <th className={numClass}>На сумму</th>}
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((l) => {
              const m = material(l.materialId);
              return (
                <tr key={l.id}>
                  <td>
                    <span className={s.strong}>{m?.name}</span> {isExpired(l, today) && <Badge tone="danger">Срок истёк, спишите</Badge>}
                    <span className={s.muted}>
                      серия {l.lot || 'не указана'}
                      {l.expiry ? `, до ${formatDate(l.expiry)}` : ', без срока'}
                    </span>
                  </td>
                  <td>{l.batchId ? 'Излишек в известной партии' : 'Новая партия'}</td>
                  <td>{m?.unit}</td>
                  <td className={numClass}>{l.qty}</td>
                  {manager && (
                    <td className={numClass}>
                      {l.packPriceKop ? formatKop(l.packPriceKop) : 'цены нет'}
                      {m && m.packSize > 1 && (
                        <span className={s.muted}>
                          в упаковке {m.packSize} {m.unit}
                        </span>
                      )}
                    </td>
                  )}
                  {manager && <td className={numClass}>{formatKop(unitsValue([l], view.materials) ?? 0)}</td>}
                </tr>
              );
            })}
          </tbody>
        </Table>
        {manager && (
          <p>
            Итого: <b>{formatKop(unitsValue(doc.lines, view.materials) ?? 0)}</b>. Поставщика нет, поэтому в «Финансы» документ не попадает.
          </p>
        )}
      </div>
      {pricing && <PricesModal doc={doc} view={view} onClose={() => setPricing(false)} />}
    </>
  );
}

function PricesModal({ doc, view, onClose }: { doc: StockReceipt; view: MaterialsView; onClose: () => void }) {
  const toast = useToast();
  const [prices, setPrices] = useState(() => Object.fromEntries(doc.lines.filter((l) => !l.batchId).map((l) => [l.id, l.packPriceKop ? kopToInput(l.packPriceKop) : ''])));
  const check = useOperationalMutation((p: { lineId: string; packPriceKop: number }[]) => api.checkReceiptPrices(doc.id, p));
  const lines = doc.lines.filter((l) => !l.batchId).map((l) => ({ ...l, packPriceKop: parseRub(prices[l.id]) }));
  const save = () =>
    check.mutate(
      lines.map((l) => ({ lineId: l.id, packPriceKop: l.packPriceKop })),
      {
        onSuccess: () => {
          toast.notify('Цены сохранены.');
          onClose();
        },
        onError: toast.fail,
      },
    );
  return (
    <Modal open title={`Цены в ${doc.number}`} onClose={onClose}>
      <div className={s.lines}>
        {lines.map((l) => (
          <TextField
            key={l.id}
            label={`${view.materials.find((m) => m.id === l.materialId)?.name}, серия ${l.lot || 'не указана'}: цена упаковки, ₽`}
            inputMode="decimal"
            value={prices[l.id]}
            onChange={(e) => setPrices((x) => ({ ...x, [l.id]: e.target.value }))}
          />
        ))}
      </div>
      <p>
        Итого: <b>{formatKop(unitsValue(lines, view.materials) ?? 0)}</b>
      </p>
      <div className={s.formActions}>
        <Button variant="primary" disabled={check.isPending || lines.some((l) => !(l.packPriceKop > 0))} onClick={save}>
          Подтвердить цены
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}
