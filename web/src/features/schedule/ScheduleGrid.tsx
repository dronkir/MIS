import type { MouseEvent } from 'react';
import type { AppointmentView } from '../../data/contract';
import { PAYMENT_LABEL, STATUS_LABEL } from '../../domain/appointment';
import { clinicParts, hhmm } from '../../domain/time';
import type { Employee, Room, RoomBlock, Shift } from '../../domain/types';
import s from './schedule.module.css';

export const DAY_START_MIN = 9 * 60;
export const DAY_END_MIN = 22 * 60;
/** 15 минут = 16 px, как в макете. */
const PX_PER_MIN = 16 / 15;

const y = (iso: string) => (clinicParts(iso).minuteOfDay - DAY_START_MIN) * PX_PER_MIN;
const h = (start: string, end: string) => (clinicParts(end).minuteOfDay - clinicParts(start).minuteOfDay) * PX_PER_MIN;

interface Props {
  rooms: Room[];
  employees: Employee[];
  appointments: AppointmentView[];
  shifts: Shift[];
  blocks: RoomBlock[];
  selectedId?: string;
  nowIso?: string;
  onSelect: (id: string) => void;
  onEmptySlot: (roomId: string, minuteOfDay: number) => void;
}

function visitClass(a: AppointmentView) {
  if (a.status === 'completed' && (a.payment === 'unpaid' || a.payment === 'partial')) return s.st_unpaid;
  return s[`st_${a.status}`];
}

export function ScheduleGrid({ rooms, employees, appointments, shifts, blocks, selectedId, nowIso, onSelect, onEmptySlot }: Props) {
  const hours: number[] = [];
  for (let m = DAY_START_MIN; m <= DAY_END_MIN - 60; m += 60) hours.push(m);
  const heightPx = (DAY_END_MIN - DAY_START_MIN) * PX_PER_MIN;
  const nowY = nowIso ? y(nowIso) : null;
  const doctor = (id: string) => employees.find((e) => e.id === id)?.shortName ?? '';
  const cols = `56px repeat(${rooms.length}, minmax(220px, 1fr))`;

  const handleColumnClick = (e: MouseEvent<HTMLDivElement>, roomId: string) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const minute = DAY_START_MIN + Math.floor((e.clientY - rect.top) / PX_PER_MIN / 15) * 15;
    onEmptySlot(roomId, minute);
  };

  return (
    <div className={s.gridWrap}>
      <div className={s.gridHead} style={{ gridTemplateColumns: cols }}>
        <div />
        {rooms.map((r) => (
          <div key={r.id} className={s.roomHead}>
            <div className={s.roomName}>{r.name}</div>
            <div className={s.roomMeta}>
              {shifts
                .filter((x) => x.roomId === r.id)
                .sort((a, b) => a.start.localeCompare(b.start))
                .map((x) => `${clinicParts(x.start).hh}–${clinicParts(x.end).hh} ${doctor(x.doctorId)}`)
                .join(' · ') || 'Нет смен'}
            </div>
          </div>
        ))}
      </div>
      <div className={s.gridBody} style={{ gridTemplateColumns: cols }}>
        <div className={s.hours} style={{ height: heightPx }} aria-hidden="true">
          {hours.map((m) => (
            <div key={m} className={s.hour} style={{ top: Math.max(0, (m - DAY_START_MIN) * PX_PER_MIN - 6) }}>
              {m / 60}:00
            </div>
          ))}
        </div>
        {rooms.map((r) => {
          const list = appointments.filter((a) => a.roomId === r.id).sort((a, b) => a.start.localeCompare(b.start));
          return (
            <div
              key={r.id}
              className={s.column}
              style={{ height: heightPx }}
              onClick={(e) => handleColumnClick(e, r.id)}
              role="list"
              aria-label={`${r.name}: визиты`}
            >
              {blocks
                .filter((b) => b.roomId === r.id)
                .map((b) => (
                  <div key={b.start} className={s.block} style={{ top: y(b.start), height: h(b.start, b.end) }}>
                    {b.reason}
                  </div>
                ))}
              {list.map((a) => {
                const payment = a.status === 'completed' && a.payment !== 'none' ? `, ${PAYMENT_LABEL[a.payment].toLowerCase()}` : '';
                const flag = a.cancelRequestedAt ? ', запрос на отмену' : '';
                const heightPx = Math.max(h(a.start, a.end) - 2, 14);
                return (
                  <div role="listitem" key={a.id} className={s.visitSlot} style={{ top: y(a.start) + 1, height: heightPx }}>
                    <button
                      type="button"
                      className={[s.visit, visitClass(a), heightPx < 30 && s.compact, a.cancelRequestedAt && s.cancelReq, selectedId === a.id && s.selected].filter(Boolean).join(' ')}
                      aria-pressed={selectedId === a.id}
                      aria-label={`${hhmm(a.start)}–${hhmm(a.end)} ${a.patientShortName}, ${a.title}. ${STATUS_LABEL[a.status]}${payment}${flag}`}
                      onClick={() => onSelect(a.id)}
                    >
                      <span className={s.visitTitle}>
                        {hhmm(a.start)} {a.patientShortName}
                        {a.hasMedicalAlert && (
                          <span className={s.alertDot} title="Есть медпредупреждение" aria-hidden="true">
                            !
                          </span>
                        )}
                      </span>
                      <span className={s.visitSvc}>{a.cancelRequestedAt ? `Запрос на отмену · ${a.title}` : a.title}</span>
                    </button>
                  </div>
                );
              })}
              {nowY !== null && nowY > 0 && nowY < heightPx && <div className={s.now} style={{ top: nowY }} aria-hidden="true" />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
