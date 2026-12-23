import { useState } from 'react';
import type { MaterialsView } from '../../data/contract';
import { formatDate } from '../../domain/time';
import { Badge, Button, Empty, Segmented, Table } from '../../ui';
import s from '../shared/backoffice.module.css';
import { MoveForm } from './MoveForm';

export function MovesTab({ view }: { view: MaterialsView }) {
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<'transfer' | 'writeoff'>('transfer');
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
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id}>
                <td>
                  {formatDate(m.date)}
                  <span className={s.muted}>{m.number}</span>
                </td>
                <td>
                  {m.kind === 'transfer' ? (
                    `${warehouse(m.fromId)} → ${warehouse(m.toId)}`
                  ) : (
                    <>
                      {warehouse(m.fromId)} <Badge>{m.reason}</Badge>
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
                <td>{m.createdBy}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
