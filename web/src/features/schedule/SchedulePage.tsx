import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useSession } from '../../app/session';
import { useDay, useDirectory } from '../../data/queries';
import { holdsSlot, STATUS_LABEL, STATUS_ORDER } from '../../domain/appointment';
import { addDays, clinicIso, durationMin, formatDay, formatDuration } from '../../domain/time';
import { Button, controlClass, ErrorState, Kpi, LinkButton, Loading } from '../../ui';
import { ToPayQueue } from '../shared/ToPayQueue';
import { ActionList } from './ActionList';
import { ScheduleGrid } from './ScheduleGrid';
import { VisitAside } from './VisitAside';
import s from './schedule.module.css';

const LEGEND = [...STATUS_ORDER.map((k) => ({ key: k, name: STATUS_LABEL[k] })), { key: 'unpaid', name: 'Завершён, ждёт оплаты' }];

export function SchedulePage() {
  const { today, now, can } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const date = params.get('date') ?? today;
  const doctorId = params.get('doctor') ?? '';
  const [selectedId, setSelectedId] = useState<string | undefined>(params.get('visit') ?? undefined);
  const [q, setQ] = useState('');

  const dir = useDirectory();
  const day = useDay(date);

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const appointments = useMemo(
    () => (day.data?.appointments ?? []).filter((a) => !doctorId || a.doctorId === doctorId),
    [day.data, doctorId],
  );

  const kpi = useMemo(() => {
    if (!day.data || !dir.data) return [];
    const byRoom = dir.data.rooms.map((r) => {
      const shiftMin = day.data.shifts.filter((x) => x.roomId === r.id).reduce((n, x) => n + durationMin(x.start, x.end), 0);
      const busy = day.data.appointments.filter((a) => a.roomId === r.id && holdsSlot(a)).reduce((n, a) => n + durationMin(a.start, a.end), 0);
      return { label: `${r.name}, загрузка`, value: shiftMin ? `${Math.round((busy / shiftMin) * 100)}%` : '—', free: shiftMin - busy };
    });
    const active = day.data.appointments.filter(holdsSlot);
    const came = active.filter((a) => ['arrived', 'in_chair', 'completed'].includes(a.status)).length;
    const free = byRoom.reduce((n, r) => n + Math.max(0, r.free), 0);
    return [
      ...byRoom,
      { label: 'Визитов за день', value: `${active.length} · пришли ${came}` },
      { label: 'Свободно в сменах', value: formatDuration(free) },
    ];
  }, [day.data, dir.data]);

  if (dir.isLoading || day.isLoading) return <Loading what="Загружаю расписание" />;
  if (dir.error || day.error || !dir.data || !day.data) return <ErrorState error={dir.error ?? day.error} />;

  const rooms = dir.data.rooms;
  const employees = dir.data.employees;
  const selected = day.data.appointments.find((a) => a.id === selectedId);
  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? '';
  const doctorName = (id: string) => employees.find((e) => e.id === id)?.shortName ?? '';

  return (
    <>
      <div className={s.toolbar}>
        <h1>Расписание</h1>
        <div className={s.dayNav} role="group" aria-label="Выбор дня">
          <Button className={s.iconBtn} aria-label="Предыдущий день" onClick={() => setParam('date', addDays(date, -1))}>
            ‹
          </Button>
          <label>
            <span className="visually-hidden">Дата</span>
            <input type="date" className={controlClass} value={date} onChange={(e) => e.target.value && setParam('date', e.target.value)} />
          </label>
          <Button className={s.iconBtn} aria-label="Следующий день" onClick={() => setParam('date', addDays(date, 1))}>
            ›
          </Button>
          {date !== today && (
            <Button variant="ghost" onClick={() => setParam('date', '')}>
              Сегодня
            </Button>
          )}
        </div>
        <span aria-live="polite">{formatDay(date)}</span>
        <label className={s.doctorFilter}>
          Врач
          <select value={doctorId} onChange={(e) => setParam('doctor', e.target.value)}>
            <option value="">Все врачи</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.shortName}, {e.specialty}
              </option>
            ))}
          </select>
        </label>
        <form
          className={s.search}
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            navigate(`/patients?q=${encodeURIComponent(q)}`);
          }}
        >
          <input className={controlClass} aria-label="Поиск пациента" placeholder="Поиск: ФИО или телефон" value={q} onChange={(e) => setQ(e.target.value)} />
          {can('appointment.create') && (
            <LinkButton to={`/booking?date=${date}`} variant="primary">
              + Записать
            </LinkButton>
          )}
        </form>
      </div>

      {can('payment.create') && date === today && <ToPayQueue />}

      <div className={s.summary}>
        {kpi.map((k) => (
          <Kpi key={k.label} label={k.label} value={k.value} />
        ))}
        <ul className={s.legend} aria-label="Обозначения статусов">
          {LEGEND.map((l) => (
            <li key={l.key}>
              <span className={`${s.swatch} ${s[`st_${l.key}`]}`} />
              {l.name}
            </li>
          ))}
        </ul>
      </div>

      <div className={s.layout}>
        <ScheduleGrid
          rooms={rooms}
          employees={employees}
          appointments={appointments}
          shifts={day.data.shifts}
          blocks={day.data.blocks}
          selectedId={selectedId}
          nowIso={date === today ? now : undefined}
          onSelect={(id) => {
            setSelectedId(id);
            setParam('visit', id);
          }}
          onEmptySlot={(roomId, minute) => {
            if (can('appointment.create')) navigate(`/booking?room=${roomId}&start=${encodeURIComponent(clinicIso(date, minute))}`);
          }}
        />
        <aside className={s.aside} aria-label="Панель визита">
          {selected ? (
            <VisitAside key={selected.id} appt={selected} roomName={roomName(selected.roomId)} doctorName={doctorName(selected.doctorId)} />
          ) : (
            <p className={s.rules}>Выберите визит в сетке, чтобы увидеть детали. Клик по пустому месту в сетке открывает новую запись на это время.</p>
          )}
          <ActionList appointments={day.data.appointments} roomName={roomName} />
        </aside>
      </div>
    </>
  );
}
