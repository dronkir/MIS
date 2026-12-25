import { useState, type KeyboardEvent } from 'react';
import { useSession } from '../../app/session';
import { useDirectory, usePatients, usePatientSummary } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { formatDate, formatDayMonth, hhmm } from '../../domain/time';
import { Badge, Callout, Card, MarkerChips, TextField, useDebounced } from '../../ui';
import { HealthBanner } from '../shared/HealthBanner';
import { NewPatientForm } from '../shared/NewPatientForm';
import s from './booking.module.css';

export function PatientBrief({ patientId }: { patientId: string }) {
  const { can } = useSession();
  const { data } = usePatientSummary(patientId);
  const markerDefs = useDirectory().data?.markers ?? [];
  if (!data) return null;
  return (
    <Card aria-label="Сводка по пациенту">
      <h2>Что важно знать</h2>
      {can('patient.card.view') && <HealthBanner patientId={patientId} hasAlert={data.hasMedicalAlert} alerts={data.patient.medicalAlerts} />}
      <MarkerChips codes={data.markers.filter((m) => m !== 'medical')} defs={markerDefs} />
      {data.patient.complaints
        .filter((c) => c.status === 'active')
        .map((c) => (
          <Callout key={c.id} tone="warn" title="Активная жалоба">
            <span>
              {c.text} · {formatDate(c.createdAt)}
            </span>
          </Callout>
        ))}
      <div className={s.badges}>
        {data.debtKop > 0 && <Badge tone="warn">Долг {formatKop(data.debtKop)}</Badge>}
        {data.advanceKop > 0 && <Badge tone="teal">Аванс {formatKop(data.advanceKop)}</Badge>}
        {data.activePlans.map((pl) => (
          <Badge key={pl.id} tone="info">
            План № {pl.number} «{pl.title}»: {pl.doneCount} из {pl.itemCount}
          </Badge>
        ))}
        {data.debtKop === 0 && data.advanceKop === 0 && data.activePlans.length === 0 && <span className={s.muted}>{can('plan.view') ? 'Долгов и незавершённых лечений нет.' : 'Долгов нет.'}</span>}
      </div>
      {data.upcoming.length > 0 ? (
        <Callout tone="warn" title="Уже записан">
          {data.upcoming.map((a) => (
            <span key={a.id}>
              {formatDayMonth(a.start)}, {hhmm(a.start)} · {a.title}
            </span>
          ))}
        </Callout>
      ) : (
        <span className={s.muted}>Будущих визитов нет.</span>
      )}
    </Card>
  );
}

/** `onEnter` — выбрали с клавиатуры: экран может сразу перевести к следующему полю. */
export function PatientPicker({ selectedId, onSelect, onEnter }: { selectedId: string; onSelect: (id: string) => void; onEnter?: () => void }) {
  const markerDefs = useDirectory().data?.markers ?? [];
  const [q, setQ] = useState('');
  const asked = useDebounced(q);
  const results = usePatients(asked);
  const list = (results.data ?? []).slice(0, q ? 8 : 0);
  const [active, setActive] = useState(0);
  /** Список ещё от прошлого запроса: Enter по нему выбрал бы не того пациента. */
  const settled = asked === q && !results.isPlaceholderData && !results.isLoading;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), list.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const p = settled ? list[active] : undefined;
      if (!p) return;
      onSelect(p.id);
      onEnter?.();
    }
  };
  const [formOpen, setFormOpen] = useState(false);

  return (
    <Card aria-labelledby="patient-title">
      <h2 id="patient-title">Пациент</h2>
      <TextField
        label="Поиск по части ФИО или телефона"
        type="search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKey}
        hint={list.length > 0 ? 'Стрелки выбирают в списке, Enter подтверждает.' : undefined}
        placeholder="Например: 000-77 или Ковал"
        autoFocus
      />
      <div role="radiogroup" aria-label="Найденные пациенты" className={s.results}>
        {list.map((p, i) => (
          <label key={p.id} className={`${s.result} ${selectedId === p.id ? s.resultSelected : i === active ? s.resultActive : ''}`}>
            <input type="radio" name="patient" checked={selectedId === p.id} onChange={() => onSelect(p.id)} className="visually-hidden" />
            <span className={s.resultName}>{p.fullName}</span>
            <span>{p.phone}</span>
            <span>{formatDate(p.birthDate)}</span>
            <MarkerChips codes={p.markers.filter((m) => m !== 'debt')} defs={markerDefs} max={4} compact />
            {p.debtKop > 0 && <Badge tone="warn">Долг {formatKop(p.debtKop)}</Badge>}
            {p.advanceKop > 0 && <Badge tone="teal">Аванс {formatKop(p.advanceKop)}</Badge>}
          </label>
        ))}
        {q && results.data?.length === 0 && <span className={s.muted}>Никого не нашли. Создайте нового пациента ниже.</span>}
      </div>

      <details open={formOpen} onToggle={(e) => setFormOpen((e.target as HTMLDetailsElement).open)} className={s.newPatient}>
        <summary>+ Новый пациент</summary>
        <NewPatientForm
          onDone={(id) => {
            onSelect(id);
            setFormOpen(false);
          }}
        />
      </details>
    </Card>
  );
}
