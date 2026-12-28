import { useState } from 'react';
import { ApiError } from '../../data/contract';
import type { CabinetDay, CabinetDoctor, CabinetInfo, CabinetSlot } from '../../domain/cabinet';
import { clinicParts, formatDay, hhmm } from '../../domain/time';
import { Button, Callout, experienceText } from '../../ui';
import s from './cabinet.module.css';

export const messageOf = (e: unknown) =>
  e instanceof ApiError && e.code !== 'OFFLINE' ? e.message : 'Нет связи с клиникой. Проверьте интернет и повторите или позвоните нам.';

export function Problem({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <Callout tone="danger" role="alert">
      <span>{messageOf(error)}</span>
      {onRetry && (
        <span>
          <Button size="lg" onClick={onRetry}>
            Повторить
          </Button>
        </span>
      )}
    </Callout>
  );
}

export const doctorOf = (info: CabinetInfo, id: string) => info.doctors.find((d) => d.id === id);
/** «Понедельник» не нужен: «Пн, 8 февраля, 12:00». */
export const whenText = (start: string) => `${formatDay(clinicParts(start).date)}, ${hhmm(start)}`;

export function BackButton({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button type="button" data-back className={s.back} onClick={onClick}>
      ‹ {children}
    </button>
  );
}

const PARTS = [
  { label: 'Утро', until: 12 },
  { label: 'День', until: 17 },
  { label: 'Вечер', until: 24 },
];

/** Выбор дня и времени. Дней без свободного времени здесь нет: нажать можно только на то, что доступно. */
export function SlotPicker({ days, info, value, onChange }: { days: CabinetDay[]; info: CabinetInfo; value: CabinetSlot | null; onChange: (slot: CabinetSlot | null) => void }) {
  const [doctorId, setDoctorId] = useState('');
  const [picked, setPicked] = useState('');
  const doctors = [...new Set(days.flatMap((d) => d.slots.map((x) => x.doctorId)))].map((id) => doctorOf(info, id)).filter((d): d is CabinetDoctor => Boolean(d));
  const open = days.map((d) => ({ ...d, slots: d.slots.filter((x) => !doctorId || x.doctorId === doctorId) })).filter((d) => d.slots.length > 0);
  const day = open.find((d) => d.date === picked) ?? open[0];

  if (!day) {
    return (
      <Callout tone="warn" title="Свободного времени на ближайший месяц нет">
        <span>Позвоните в клинику, администратор внесёт вас в лист ожидания: {info.clinicPhone}.</span>
      </Callout>
    );
  }
  const today = clinicParts(info.now).date;
  const shown = doctors.filter((d) => day.slots.some((x) => x.doctorId === d.id));
  return (
    <div className={s.picker}>
      {doctors.length > 1 && (
        <div className={s.chips} role="group" aria-label="Врач">
          {[{ id: '', label: 'Любой врач' }, ...doctors.map((d) => ({ id: d.id, label: `${shortDoctor(d)}, ${d.specialty}` }))].map((d) => (
            <button
              key={d.id}
              type="button"
              className={d.id === doctorId ? `${s.chip} ${s.on}` : s.chip}
              aria-pressed={d.id === doctorId}
              onClick={() => {
                setDoctorId(d.id);
                onChange(null);
              }}
            >
              {d.label}
            </button>
          ))}
        </div>
      )}
      <div className={s.days} role="group" aria-label="День">
        {open.map((d) => {
          const [weekday, date] = formatDay(d.date).split(', ');
          return (
            <button
              key={d.date}
              type="button"
              className={d.date === day.date ? `${s.day} ${s.on}` : s.day}
              aria-pressed={d.date === day.date}
              onClick={() => {
                setPicked(d.date);
                onChange(null);
              }}
            >
              <small>{d.date === today ? 'Сегодня' : weekday}</small>
              {date}
            </button>
          );
        })}
      </div>
      {shown.map((d) => (
        <section key={d.id} className={s.doctor} aria-label={d.fullName}>
          <div>
            <b>{d.fullName}</b>
            <div className={s.muted}>
              {d.specialty}
              {d.practiceSince && `, ${experienceText(d.practiceSince, today)}`}
            </div>
          </div>
          {PARTS.map((p, i) => {
            const from = i === 0 ? 0 : PARTS[i - 1].until;
            const list = day.slots.filter((x) => x.doctorId === d.id && clinicParts(x.start).hh >= from && clinicParts(x.start).hh < p.until);
            if (list.length === 0) return null;
            return (
              <div key={p.label} className={s.part}>
                <span className={s.muted}>{p.label}</span>
                <div className={s.times}>
                  {list.map((x) => {
                    const on = value?.start === x.start && value.doctorId === x.doctorId;
                    return (
                      <button key={x.start} type="button" className={on ? `${s.time} ${s.on}` : s.time} aria-pressed={on} onClick={() => onChange(x)}>
                        {hhmm(x.start)}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

const shortDoctor = (d: CabinetDoctor) => {
  const [last, first, middle] = d.fullName.split(' ');
  return `${last} ${[first, middle].filter(Boolean).map((x) => `${x[0]}.`).join(' ')}`;
};
