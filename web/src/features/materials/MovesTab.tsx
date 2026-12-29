import { useState } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import type { StockMove } from '../../domain/materials';
import { formatDate } from '../../domain/time';
import { Badge, Button, Empty, Segmented, Table } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';
import { MoveForm } from './MoveForm';

export function MovesTab({ view }: { view: MaterialsView }) {
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<'transfer' | 'writeoff'>('transfer');
  const { can, user, today } = useSession();
  const [cancelling, setCancelling] = useState<StockMove | null>(null);
  const cancel = useOperationalMutation((a: { id: string; reason: string }) => api.cancelStockMove(a.id, a.reason));
  const canCancel = (m: StockMove) => !m.cancelled && !m.inventoryId && (can('materials.cost.view') || (m.createdBy === user.name && m.date === today));
  const rows = view.moves.filter((m) => m.kind === kind);
  const warehouse = (id?: string) => view.warehouses.find((w) => w.id === id)?.name ?? '—';
  const material = (id: string) => view.materials.find((m) => m.id === id);
  return (
    <>
      <div className={s.toolbar}>
        <Segmented
          legend="Показать"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'transfer', label: 'Перемещения' },
            { value: 'writeoff', label: 'Списания' },
          ]}
        />
        <div className={s.toolbarEnd}>
          <Button variant="primary" onClick={() => setAdding(true)} disabled={adding}>
            + Перемещение
          </Button>
        </div>
      </div>
      {adding && <MoveForm kind="transfer" view={view} onDone={() => setAdding(false)} />}
      {rows.length === 0 ? (
        <Empty>Документов пока нет.</Empty>
      ) : (
        <Table caption={kind === 'transfer' ? 'Перемещения между складами' : 'Списания материалов'}>
          <thead>
            <tr>
              <th>Дата</th>
              <th>{kind === 'transfer' ? 'Откуда и куда' : 'Склад и причина'}</th>
              <th>Материалы</th>
              <th>Кто провёл</th>
              <th>
                <span className="visually-hidden">Действия</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id} className={m.cancelled ? s.cancelled : undefined}>
                <td>
                  {formatDate(m.date)}
                  <span className={s.muted}>{m.inventoryId ? <Link to={`/materials/moves/${m.id}`}>{m.number}</Link> : m.number}</span>
                </td>
                <td>
                  {m.kind === 'transfer' ? (
                    `${warehouse(m.fromId)} → ${warehouse(m.toId)}`
                  ) : (
                    <>
                      {warehouse(m.fromId)} <Badge>{m.reason}</Badge>
                      {m.inventoryId && (
                        <span className={s.muted}>
                          {m.cause}, <Link to={`/materials/inventory/${m.inventoryId}`}>инвентаризация {view.inventories.find((i) => i.id === m.inventoryId)?.number}</Link>
                        </span>
                      )}
                    </>
                  )}
                </td>
                <td>
                  <ul className={s.list}>
                    {m.lines.map((l) => (
                      <li key={l.materialId}>
                        {material(l.materialId)?.name}: {l.qty} {material(l.materialId)?.unit}
                        <span className={s.muted}>
                          {l.lots.map((x) => `серия ${x.lot || 'не указана'}${l.lots.length > 1 ? `: ${x.qty}` : ''}${x.expiry ? `, до ${formatDate(x.expiry)}` : ''}`).join('; ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                </td>
                <td>
                  {m.createdBy}
                  {m.cancelled && (
                    <span className={s.muted}>
                      Отменено: {m.cancelled.reason} ({m.cancelled.by})
                    </span>
                  )}
                </td>
                <td>
                  {canCancel(m) && (
                    <Button variant="danger" onClick={() => setCancelling(m)} aria-label={`Отменить документ ${m.number}`}>
                      Отменить
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {cancelling && (
        <ReasonModal
          title={`Отменить ${cancelling.number}?`}
          text={cancelling.kind === 'transfer' ? 'Товар вернётся на прежний склад. Нельзя, если его уже израсходовали.' : 'Списанное вернётся на склад в те же партии.'}
          action="Отменить документ"
          onClose={() => setCancelling(null)}
          run={(reason) => cancel.mutateAsync({ id: cancelling.id, reason })}
        />
      )}
    </>
  );
}
