import { Link } from 'react-router';
import { useSession } from '../../app/session';
import type { MaterialsView } from '../../data/contract';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Empty, numClass, PageHeader, Table } from '../../ui';
import s from '../shared/backoffice.module.css';
import d from './InventoryDoc.module.css';

/** Списание недостачи по инвентаризации. Только для чтения: ошибку исправляет новая инвентаризация. */
export function WriteoffDoc({ view, id }: { view: MaterialsView; id: string }) {
  const { can } = useSession();
  const manager = can('materials.cost.view');
  const back = { to: '/materials/writeoffs', label: 'Все списания' };
  const doc = view.moves.find((m) => m.id === id);
  const inv = view.inventories.find((i) => i.id === doc?.inventoryId);
  if (!doc || !inv) {
    return (
      <>
        <PageHeader title="Списание" back={back} />
        <Empty>Такого документа нет.</Empty>
      </>
    );
  }
  return (
    <>
      <PageHeader title={`Списание ${doc.number} от ${formatDate(doc.date)}`} back={back} meta={<Badge>{doc.reason}</Badge>} />
      <div className={s.panel}>
        <dl className={d.facts}>
          <div>
            <dt>Склад</dt>
            <dd>{view.warehouses.find((w) => w.id === doc.fromId)?.name}</dd>
          </div>
          <div>
            <dt>Основание</dt>
            <dd>
              <Link to={`/materials/inventory/${inv.id}`}>Инвентаризация {inv.number}</Link>
            </dd>
          </div>
          <div>
            <dt>Чем объясняется</dt>
            <dd>{doc.cause}</dd>
          </div>
          <div>
            <dt>Ответственный</dt>
            <dd>{inv.responsible}</dd>
          </div>
          <div>
            <dt>Провёл</dt>
            <dd>{doc.createdBy}</dd>
          </div>
        </dl>
        <Table caption={`Списанные материалы ${doc.number}`}>
          <thead>
            <tr>
              <th>Материал</th>
              <th>Единица</th>
              <th className={numClass}>Списано</th>
              {manager && <th className={numClass}>На сумму</th>}
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((l) => {
              const m = view.materials.find((x) => x.id === l.materialId);
              return (
                <tr key={l.materialId}>
                  <td>
                    <span className={s.strong}>{m?.name}</span>
                    {m?.specs && <span className={s.muted}>{m.specs}</span>}
                  </td>
                  <td>{m?.unit}</td>
                  <td className={numClass}>{l.qty}</td>
                  {manager && <td className={numClass}>{formatKop(l.costKop ?? 0)}</td>}
                </tr>
              );
            })}
          </tbody>
        </Table>
        {manager && (
          <p>
            Итого: <b>{formatKop(doc.lines.reduce((n, l) => n + (l.costKop ?? 0), 0))}</b>
          </p>
        )}
      </div>
    </>
  );
}
