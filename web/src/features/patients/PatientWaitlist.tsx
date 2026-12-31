import { useState } from 'react';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import type { WaitlistItem } from '../../data/contract';
import { useWaitlist } from '../../data/queries';
import { formatDate } from '../../domain/time';
import { Badge, Button, Card, Empty, ErrorState, LinkButton, Loading, Table } from '../../ui';
import { RemoveModal, WaitlistDetails, WaitlistOutcome } from '../waitlist/WaitlistParts';
import s from './patient.module.css';

/** Лист ожидания в карточке: что пациент ждёт сейчас и чем закончились прежние задачи. */
export function PatientWaitlist({ patientId, onAdd }: { patientId: string; onAdd: () => void }) {
  const { today } = useSession();
  const list = useWaitlist(true, { scope: 'all', patientId });
  const [removing, setRemoving] = useState<WaitlistItem | null>(null);
  if (list.isLoading) return <Loading />;
  if (fatal(list.error) || !list.data) return <ErrorState error={list.error} />;
  const open = list.data.filter((w) => !w.closed);
  const closed = list.data.filter((w) => w.closed);

  const table = (caption: string, rows: WaitlistItem[]) => (
    <Table caption={caption}>
      <thead>
        <tr>
          <th>Тип задачи</th>
          <th>К кому</th>
          <th>Дата</th>
          <th>Жалоба и комментарий</th>
          <th>{rows === open ? <span className="visually-hidden">Действия</span> : 'Чем закончилась'}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((w) => (
          <tr key={w.id}>
            <td>{w.taskType ?? '—'}</td>
            <td>
              {w.doctorName ?? 'Любой врач'}
              <div className={s.muted}>{w.specialty}</div>
            </td>
            <td className={s.nowrap}>
              {formatDate(w.date)}
              {!w.closed && w.date < today && (
                <div>
                  <Badge tone="warn">Дата прошла</Badge>
                </div>
              )}
            </td>
            <td>
              <WaitlistDetails w={w} />
            </td>
            <td>
              {w.closed ? (
                <WaitlistOutcome w={w} />
              ) : (
                <div className={s.actions}>
                  <LinkButton to={`/booking?waitlist=${w.id}&patient=${patientId}&date=${w.date < today ? today : w.date}`}>Записать</LinkButton>
                  <Button onClick={() => setRemoving(w)}>Снять с листа</Button>
                </div>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  );

  return (
    <div className={s.stack}>
      <Card aria-labelledby="wait-open">
        <h2 id="wait-open">Ждёт записи</h2>
        {open.length === 0 ? <span className={s.muted}>Пациента нет в листе ожидания.</span> : table('Открытые задачи пациента', open)}
        <div className={s.actions}>
          <Button onClick={onAdd}>Добавить в лист ожидания</Button>
        </div>
      </Card>
      <Card aria-labelledby="wait-closed">
        <h2 id="wait-closed">История листа ожидания</h2>
        {closed.length === 0 ? <Empty>Закрытых задач нет.</Empty> : table('Закрытые задачи пациента', closed)}
      </Card>
      {removing && <RemoveModal w={removing} onClose={() => setRemoving(null)} />}
    </div>
  );
}
