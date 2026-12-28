import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { MAX_UPCOMING, MOVE_LEAD_MIN, type CabinetInfo, type CabinetPerson, type CabinetVisit, type CabinetVisitState } from '../../domain/cabinet';
import { formatDate, hhmm } from '../../domain/time';
import { Badge, Button, Callout, Card, Loading, Modal, type Tone } from '../../ui';
import { doctorOf, Problem, whenText } from './shared';
import { useCabinet } from './client';
import s from './cabinet.module.css';

export const VISIT_STATE: Record<CabinetVisitState, { label: string; tone: Tone }> = {
  booked: { label: 'Вы записаны', tone: 'info' },
  confirmed: { label: 'Визит подтверждён', tone: 'ok' },
  cancel_requested: { label: 'Просьба об отмене отправлена', tone: 'warn' },
  in_clinic: { label: 'Вы в клинике', tone: 'teal' },
  completed: { label: 'Приём состоялся', tone: 'neutral' },
  missed: { label: 'Вы не пришли', tone: 'neutral' },
  cancelled: { label: 'Отменён', tone: 'neutral' },
};
export const OPEN_STATES: CabinetVisitState[] = ['booked', 'confirmed', 'cancel_requested', 'in_clinic'];

export function CabinetHome({ info, person, done, onBook, onMove }: { info: CabinetInfo; person: CabinetPerson; done?: string; onBook: () => void; onMove: (v: CabinetVisit) => void }) {
  const { api, scope } = useCabinet();
  const visits = useQuery({ queryKey: [scope, 'visits', person.id], queryFn: () => api.visits(person.id), refetchInterval: 30_000 });
  if (!visits.data) return visits.error ? <Problem error={visits.error} onRetry={() => void visits.refetch()} /> : <Loading what="Загружаем записи" />;

  const upcoming = visits.data.filter((v) => OPEN_STATES.includes(v.state) && Date.parse(v.end) > Date.parse(info.now));
  const past = visits.data.filter((v) => !upcoming.includes(v)).reverse();
  const full = upcoming.length >= MAX_UPCOMING;
  return (
    <>
      {done && (
        <Callout tone="ok" role="status">
          <b>{done}</b>
        </Callout>
      )}
      <section className={s.block} aria-labelledby="upcoming">
        <h1 id="upcoming">Предстоящие визиты</h1>
        {upcoming.length === 0 && <p className={s.muted}>Записей нет.</p>}
        {upcoming.map((v) => (
          <VisitCard key={v.id} info={info} visit={v} onMove={() => onMove(v)} />
        ))}
        {full ? (
          <p className={s.muted}>
            Онлайн можно держать не больше {MAX_UPCOMING} записей. Если нужна ещё одна, позвоните: {info.clinicPhone}
          </p>
        ) : (
          <Button variant="primary" size="lg" onClick={onBook}>
            Записаться на приём
          </Button>
        )}
      </section>
      {past.length > 0 && (
        <section className={s.block} aria-labelledby="past">
          <h2 id="past">Прошедшие</h2>
          <ul className={s.past}>
            {past.map((v) => (
              <li key={v.id}>
                <time dateTime={v.start}>{formatDate(v.start)}</time>
                <span>{doctorOf(info, v.doctorId)?.fullName}</span>
                <Badge tone={VISIT_STATE[v.state].tone}>{OPEN_STATES.includes(v.state) ? 'Время прошло' : VISIT_STATE[v.state].label}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function VisitCard({ info, visit, onMove }: { info: CabinetInfo; visit: CabinetVisit; onMove: () => void }) {
  const { api } = useCabinet();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const done = () => qc.invalidateQueries();
  const confirm = useMutation({ mutationFn: () => api.confirm(visit.id, visit.version), onSettled: done });
  const cancel = useMutation({ mutationFn: () => api.requestCancel(visit.id, visit.version), onSettled: done, onSuccess: () => setAsking(false) });
  const doctor = doctorOf(info, visit.doctorId);
  const busy = confirm.isPending || cancel.isPending;
  const asked = visit.state === 'cancel_requested';
  return (
    <Card as="article" aria-label={whenText(visit.start)}>
      <Badge tone={VISIT_STATE[visit.state].tone}>{VISIT_STATE[visit.state].label}</Badge>
      <div className={s.when}>{whenText(visit.start)}</div>
      <div>
        <div>{visit.title}</div>
        <div className={s.muted}>
          {doctor?.fullName}, {doctor?.specialty}, до {hhmm(visit.end)}
        </div>
        <div className={s.muted}>{info.clinicAddress}</div>
      </div>
      {asked && <p>Администратор снимет запись и может вам позвонить. До этого время остаётся за вами.</p>}
      {confirm.error && <Problem error={confirm.error} />}
      <div className={s.actions}>
        {visit.canConfirm && (
          <Button variant="primary" size="lg" disabled={busy} onClick={() => confirm.mutate()}>
            {asked ? 'Я всё-таки приду' : 'Подтвердить визит'}
          </Button>
        )}
        {visit.canMove && (
          <Button size="lg" disabled={busy} onClick={onMove}>
            Перенести
          </Button>
        )}
        {visit.canCancel && (
          <Button variant="ghost" size="lg" disabled={busy} onClick={() => setAsking(true)}>
            Не смогу прийти
          </Button>
        )}
      </div>
      {!visit.canMove && visit.state !== 'in_clinic' && (
        <p className={s.muted}>
          До визита меньше {MOVE_LEAD_MIN / 60} часов. Перенести его можно только по телефону: {info.clinicPhone}
        </p>
      )}
      <Modal open={asking} title="Отменить визит?" onClose={() => setAsking(false)}>
        <p>
          {whenText(visit.start)}, {doctor?.fullName}. {visit.canMove && 'Если не подходит только время, визит проще перенести.'}
        </p>
        {cancel.error && <Problem error={cancel.error} />}
        <div className={s.actions}>
          {visit.canMove && (
            <Button variant="primary" size="lg" onClick={onMove}>
              Перенести
            </Button>
          )}
          <Button variant="danger" size="lg" disabled={busy} onClick={() => cancel.mutate()}>
            Отменить визит
          </Button>
          <Button variant="ghost" size="lg" onClick={() => setAsking(false)}>
            Оставить как есть
          </Button>
        </div>
      </Modal>
    </Card>
  );
}
