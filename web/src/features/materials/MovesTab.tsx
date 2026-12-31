import { useState } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import type { StockMove, StockMoveKind } from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Button, Empty, numClass, Table } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';
import { MoveForm } from './MoveForm';

/** Перемещения и списания — отдельные вкладки с одинаковым устройством (решение 30.12). */
export function MovesTab({ view, kind }: { view: MaterialsView; kind: StockMoveKind }) {
  const [adding, setAdding] = useState(false);
  const { can, user, today } = useSession();
  const [cancelling, setCancelling] = useState<StockMove | null>(null);
  const cancel = useOperationalMutation((a: { id: string; reason: string }) => api.cancelStockMove(a.id, a.reason));
  const canCancel = (m: StockMove) => !m.cancelled && !m.inventoryId && (can('finance.manage') || (m.createdBy === user.name && m.date === today));
  const cost = kind === 'writeoff' && can('materials.cost.view');
  const rows = view.moves.filter((m) => m.kind === kind);
  const warehouse = (id?: string) => view.warehouses.find((w) => w.id === id)?.name ?? '—';
  const material = (id: string) => view.materials.find((m) => m.id === id);
  return (
    <>
      <div className={s.toolbar}>
        <span className={s.muted}>{kind === 'transfer' ? 'Между складами клиники. В расход не входит.' : 'Расход на приёмах, брак и недостача. Без списания остаток не уменьшается.'}</span>
        <div className={s.toolbarEnd}>
          <Button variant="primary" onClick={() => setAdding(true)} disabled={adding}>
            {kind === 'transfer' ? '+ Перемещение' : '+ Списание'}
          </Button>
        </div>
      </div>
      {adding && <MoveForm kind={kind} view={view} onDone={() => setAdding(false)} />}
      {rows.length === 0 ? (
        <Empty>{kind === 'transfer' ? 'Перемещений пока нет.' : 'Списаний пока нет.'}</Empty>
      ) : (
        <Table caption={kind === 'transfer' ? 'Перемещения между складами' : 'Списания материалов'}>
          <thead>
            <tr>
              <th>Дата</th>
              <th>{kind === 'transfer' ? 'Откуда и куда' : 'Склад и причина'}</th>
              <th>Материалы</th>
              {cost && <th className={numClass}>Сумма</th>}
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
                  <span className={s.muted}>{m.inventoryId ? <Link to={`/materials/writeoffs/${m.id}`}>{m.number}</Link> : m.number}</span>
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
                      </li>
                    ))}
                  </ul>
                </td>
                {cost && <td className={numClass}>{formatKop(m.lines.reduce((n, l) => n + (l.costKop ?? 0), 0))}</td>}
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
          text={cancelling.kind === 'transfer' ? 'Товар вернётся на прежний склад. Нельзя, если его уже израсходовали.' : 'Списанное вернётся на тот же склад.'}
          action="Отменить документ"
          onClose={() => setCancelling(null)}
          run={(reason) => cancel.mutateAsync({ id: cancelling.id, reason })}
        />
      )}
    </>
  );
}
