import type { MouseEvent, ReactNode } from 'react';
import type { AppointmentView } from '../../data/contract';
import { PAYMENT_LABEL, STATUS_LABEL } from '../../domain/appointment';
import { clinicParts, hhmm } from '../../domain/time';
import type { MarkerDef, RoomBlock } from '../../domain/types';
import { MarkerChips } from '../../ui';
import s from './schedule.module.css';

export const DAY_START_MIN = 9 * 60;
export const DAY_END_MIN = 22 * 60;
/** 15 минут = 16 px, как в макете. */
const PX_PER_MIN = 16 / 15;

const y = (iso: string) => (clinicParts(iso).minuteOfDay - DAY_START_MIN) * PX_PER_MIN;
const h = (start: string, end: string) => (clinicParts(end).minuteOfDay - clinicParts(start).minuteOfDay) * PX_PER_MIN;

/** Полоса смены внутри колонки: в режиме «Кабинеты» подписана врачом, в режиме «Врачи» — кабинетом. */
export interface ShiftBand {
  start: string;
  end: string;
  label: ReactNode;
}

/**
 * Колонка сетки. Одна и та же сетка рисует день по кабинетам, день по врачам и неделю
 * (колонка = день), поэтому колонка не знает, что она такое: ей дают визиты, смены и блоки.
 */
export interface GridColumn {
  key: string;
  title: ReactNode;
  meta?: ReactNode;
  appointments: AppointmentView[];
  bands: ShiftBand[];
  blocks: RoomBlock[];
  /** Клик по пустому месту: минута дня. Нет обработчика — колонка только для чтения. */
  onEmpty?: (minuteOfDay: number) => void;
  /** Подсветить колонку (сегодня в недельном виде). */
  highlight?: boolean;
  nowIso?: string;
}

interface Props {
  columns: GridColumn[];
  markers: MarkerDef[];
  selectedId?: string;
  onSelect: (id: string) => void;
  /** Узкие колонки (неделя): без услуги, только время и пациент. */
  dense?: boolean;
  label: string;
}

function visitClass(a: AppointmentView) {
  if (a.status === 'completed' && (a.payment === 'unpaid' || a.payment === 'partial')) return s.st_unpaid;
  return s[`st_${a.status}`];
}

export function ScheduleGrid({ columns, markers, selectedId, onSelect, dense, label }: Props) {
  const hours: number[] = [];
  for (let m = DAY_START_MIN; m <= DAY_END_MIN - 60; m += 60) hours.push(m);
  const heightPx = (DAY_END_MIN - DAY_START_MIN) * PX_PER_MIN;
  const cols = `56px repeat(${Math.max(columns.length, 1)}, minmax(${dense ? 120 : 200}px, 1fr))`;

  const handleColumnClick = (e: MouseEvent<HTMLDivElement>, col: GridColumn) => {
    if (e.target !== e.currentTarget || !col.onEmpty) return;
    const rect = e.currentTarget.getBoundingClientRect();
    col.onEmpty(DAY_START_MIN + Math.floor((e.clientY - rect.top) / PX_PER_MIN / 15) * 15);
  };

  return (
    <div className={s.gridWrap} aria-label={label} role="region">
      <div className={s.gridHead} style={{ gridTemplateColumns: cols }}>
        <div />
        {columns.map((c) => (
          <div key={c.key} className={`${s.roomHead} ${c.highlight ? s.colToday : ''}`}>
            <div className={s.roomName}>{c.title}</div>
            {c.meta && <div className={s.roomMeta}>{c.meta}</div>}
          </div>
        ))}
        {columns.length === 0 && <div className={s.roomHead}>Под выбранный фильтр смен нет</div>}
      </div>
      <div className={s.gridBody} style={{ gridTemplateColumns: cols }}>
        <div className={s.hours} style={{ height: heightPx }} aria-hidden="true">
          {hours.map((m) => (
            <div key={m} className={s.hour} style={{ top: Math.max(0, (m - DAY_START_MIN) * PX_PER_MIN - 6) }}>
              {m / 60}:00
            </div>
          ))}
        </div>
        {columns.map((col) => {
          const list = [...col.appointments].sort((a, b) => a.start.localeCompare(b.start));
          const nowY = col.nowIso ? y(col.nowIso) : null;
          return (
            <div
              key={col.key}
              className={`${s.column} ${col.onEmpty ? '' : s.columnReadonly}`}
              style={{ height: heightPx }}
              onClick={(e) => handleColumnClick(e, col)}
              role="list"
              aria-label={`${typeof col.title === 'string' ? col.title : col.key}: визиты`}
            >
              {col.bands.map((b) => (
                <div key={b.start} className={s.band} style={{ top: y(b.start), height: h(b.start, b.end) }} aria-hidden="true">
                  <span className={s.bandLabel}>{b.label}</span>
                </div>
              ))}
              {col.blocks.map((b) => (
                <div key={`${b.roomId}-${b.start}`} className={s.block} style={{ top: y(b.start), height: h(b.start, b.end) }}>
                  {b.reason}
                </div>
              ))}
              {list.map((a) => {
                const payment = a.status === 'completed' && a.payment !== 'none' ? `, ${PAYMENT_LABEL[a.payment].toLowerCase()}` : '';
                const flag = a.cancelRequestedAt ? ', запрос на отмену' : '';
                const complaint = a.activeComplaint ? (a.activeComplaint.urgency === 'acute' ? ', острая боль' : ', есть жалоба') : '';
                const heightPx = Math.max(h(a.start, a.end) - 2, 14);
                const chips = a.markers.filter((m) => m !== 'medical');
                return (
                  <div role="listitem" key={a.id} className={s.visitSlot} style={{ top: y(a.start) + 1, height: heightPx }}>
                    <button
                      type="button"
                      className={[
                        s.visit,
                        visitClass(a),
                        (heightPx < 30 || dense) && s.compact,
                        a.cancelRequestedAt && s.cancelReq,
                        a.activeComplaint?.urgency === 'acute' && s.acute,
                        selectedId === a.id && s.selected,
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-pressed={selectedId === a.id}
                      aria-label={`${hhmm(a.start)}–${hhmm(a.end)} ${a.patientShortName}, ${a.title}. ${STATUS_LABEL[a.status]}${payment}${flag}${complaint}`}
                      onClick={() => onSelect(a.id)}
                    >
                      <span className={s.visitTitle}>
                        {hhmm(a.start)} {a.patientShortName}
                        {a.hasMedicalAlert && (
                          <span className={s.alertDot} title="Есть медпредупреждение" aria-hidden="true">
                            !
                          </span>
                        )}
                        {heightPx >= 30 && !dense && <MarkerChips codes={chips} defs={markers} max={3} compact />}
                      </span>
                      {(heightPx < 30 || dense) && chips.length > 0 && <MarkerChips codes={chips} defs={markers} max={1} compact />}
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
