import { useState } from 'react';
import { useFreeDays } from '../../data/queries';
import type { FreeSlot } from '../../domain/schedule';
import { monthEnd, monthStart } from '../../domain/time';
import type { Employee, Room } from '../../domain/types';
import { ErrorState } from '../../ui';
import { FreeCalendar } from './FreeCalendar';
import { FreeTimes } from './FreeTimes';
import s from './booking.module.css';

/** Подбор свободного времени под услугу: тот же календарь, что у оператора колл-центра. */
export function SlotSearch({
  from,
  today,
  minutes,
  specialty,
  movingId,
  doctors,
  rooms,
  onSlot,
}: {
  from: string;
  today: string;
  minutes: number;
  /** Специализация, которой нужна услуга. Пусто — подойдёт любой врач. */
  specialty: string;
  movingId?: string;
  doctors: Employee[];
  rooms: Room[];
  onSlot: (slot: FreeSlot) => void;
}) {
  const [month, setMonth] = useState(monthStart(from));
  const [date, setDate] = useState('');
  const [any, setAny] = useState(false);
  const wanted = any ? '' : specialty;
  const free = useFreeDays({ from: month > today ? month : today, to: monthEnd(month), durationMin: minutes, specialty: wanted || undefined, movingId }, minutes >= 5 && minutes % 5 === 0);
  const days = free.data ?? [];
  if (free.error && !free.data) return <ErrorState error={free.error} />;
  return (
    <div className={s.search}>
      {wanted && <span className={s.muted}>Показано время врачей специализации «{wanted}»: она нужна для услуги.</span>}
      <FreeCalendar
        month={month}
        days={days}
        loading={free.isLoading}
        today={today}
        minutes={minutes}
        selected={date}
        doctorName={(id) => doctors.find((d) => d.id === id)?.shortName ?? ''}
        onMonth={(m) => {
          setMonth(m);
          setDate('');
        }}
        onDate={setDate}
        onSlot={onSlot}
        onAnyDoctor={wanted ? () => setAny(true) : undefined}
      />
      {date && <FreeTimes slots={days.find((d) => d.date === date)?.slots ?? []} selected={null} doctors={doctors} roomName={(id) => rooms.find((r) => r.id === id)?.name ?? ''} today={today} onSlot={onSlot} />}
    </div>
  );
}
