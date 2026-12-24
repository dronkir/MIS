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
  /** Первая колонка группы: отделяется от предыдущей группы жирной линией. */
  groupStart?: boolean;
}

/** Верхняя строка шапки: день недели над колонками кабинетов. */
export interface GridGroup {
  key: string;
  title: ReactNode;
  span: number;
  highlight?: boolean;
}

interface Props {
  columns: GridColumn[];
  markers: MarkerDef[];
  selectedId?: string;
  onSelect: (id: string) => void;
  /** Узкие колонки (неделя): без услуги, только время и пациент. */
  dense?: boolean;
  /** Неделя по всем врачам: в каждом дне по колонке на кабинет, колонки ещё уже, чем в dense. */
  groups?: GridGroup[];
  /** Почему показывать нечего. */
  emptyText?: string;
  label: string;
}

const LABEL_MIN = 15;
/** Над началом смены есть свободная полоска, куда помещается подпись врача, не закрывая визиты. */
const labelFitsAbove = (band: ShiftBand, visits: AppointmentView[]) => {
  const start = clinicParts(band.start).minuteOfDay;
  return (
    start - LABEL_MIN >= DAY_START_MIN &&
    !visits.some((a) => clinicParts(a.start).minuteOfDay < start && clinicParts(a.end).minuteOfDay > start - LABEL_MIN)
  );
};

function visitClass(a: AppointmentView) {
  if (a.status === 'completed' && (a.payment === 'unpaid' || a.payment === 'partial')) return s.st_unpaid;
  return s[`st_${a.status}`];
}

export function ScheduleGrid({ columns, markers, selectedId, onSelect, dense, groups, emptyText = 'Под выбранный фильтр смен нет', label }: Props) {
  const hours: number[] = [];
  for (let m = DAY_START_MIN; m <= DAY_END_MIN - 60; m += 60) hours.push(m);
  const heightPx = (DAY_END_MIN - DAY_START_MIN) * PX_PER_MIN;
  const cols = `56px repeat(${Math.max(columns.length, 1)}, minmax(${groups ? 58 : dense ? 120 : 200}px, 1fr))`;

  const handleColumnClick = (e: MouseEvent<HTMLDivElement>, col: GridColumn) => {
    if (e.target !== e.currentTarget || !col.onEmpty) return;
    const rect = e.currentTarget.getBoundingClientRect();
    col.onEmpty(DAY_START_MIN + Math.floor((e.clientY - rect.top) / PX_PER_MIN / 15) * 15);
  };

  return (
    <div className={s.gridWrap} aria-label={label} role="region">
      <div className={s.gridHead} style={{ gridTemplateColumns: cols }}>
        {groups && groups.length > 0 && (
          <>
            <div />
            {groups.map((g) => (
              <div key={g.key} className={`${s.groupHead} ${g.highlight ? s.colToday : ''}`} style={{ gridColumn: `span ${g.span}` }}>
                {g.title}
              </div>
            ))}
          </>
        )}
        <div />
        {columns.map((c) => (
          <div key={c.key} className={[s.roomHead, groups && s.laneHead, c.groupStart && s.groupStart, c.highlight && s.colToday].filter(Boolean).join(' ')}>
            <div className={s.roomName}>{c.title}</div>
            {c.meta && <div className={s.roomMeta}>{c.meta}</div>}
          </div>
        ))}
        {columns.length === 0 && <div className={s.roomHead}>{emptyText}</div>}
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
              className={[s.column, col.groupStart && s.groupStart, !col.onEmpty && s.columnReadonly].filter(Boolean).join(' ')}
              style={{ height: heightPx }}
              onClick={(e) => handleColumnClick(e, col)}
              role="list"
              aria-label={`${typeof col.title === 'string' ? col.title : col.key}: визиты`}
            >
              {col.bands.map((b) => (
                <div key={b.start} className={s.band} style={{ top: y(b.start), height: h(b.start, b.end) }} aria-hidden="true">
                  {!groups ? (
                    <span className={s.bandLabel}>{b.label}</span>
                  ) : (
                    labelFitsAbove(b, list) && <span className={s.laneLabel}>{b.label}</span>
                  )}
                </div>
              ))}
              {col.blocks.map((b) => (
                <div key={`${b.roomId}-${b.start}`} className={s.block} style={{ top: y(b.start), height: h(b.start, b.end) }} title={b.reason}>
                  {!groups && b.reason}
                </div>
              ))}
              {list.map((a) => {
                const payment = a.status === 'completed' && a.payment !== 'none' ? `, ${PAYMENT_LABEL[a.payment].toLowerCase()}` : '';
                const flag = a.cancelRequestedAt ? ', запрос на отмену' : '';
                const complaint = a.activeComplaint ? ', есть жалоба' : '';
                const heightPx = Math.max(h(a.start, a.end) - 2, 14);
                const chips = a.markers.filter((m) => m !== 'medical');
                return (
                  <div role="listitem" key={a.id} className={s.visitSlot} style={{ top: y(a.start) + 1, height: heightPx }}>
                    <button
                      type="button"
                      className={[
                        s.visit,
                        visitClass(a),
                        groups && s.laneVisit,
                        (heightPx < 30 || dense) && s.compact,
                        a.cancelRequestedAt && s.cancelReq,
                        selectedId === a.id && s.selected,
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-pressed={selectedId === a.id}
                      aria-label={`${hhmm(a.start)}–${hhmm(a.end)} ${a.patientShortName}, ${a.title}. ${STATUS_LABEL[a.status]}${payment}${flag}${complaint}`}
                      title={groups ? `${hhmm(a.start)}–${hhmm(a.end)} ${a.patientShortName}, ${a.title}` : undefined}
                      onClick={() => onSelect(a.id)}
                    >
                      <span className={s.visitTitle}>
                        {groups ? (
                          <>
                            <span className={s.laneTime}>{hhmm(a.start)}</span>
                            <span className={s.laneName}>{a.patientShortName}</span>
                          </>
                        ) : (
                          <>
                            {hhmm(a.start)} {a.patientShortName}
                          </>
                        )}
                        {a.hasMedicalAlert && (
                          <span className={s.alertDot} title="Есть медпредупреждение" aria-hidden="true">
                            !
                          </span>
                        )}
                        {heightPx >= 30 && !dense && !groups && <MarkerChips codes={chips} defs={markers} max={3} compact />}
                      </span>
                      {(heightPx < 30 || dense) && !groups && chips.length > 0 && <MarkerChips codes={chips} defs={markers} max={1} compact />}
                      {!groups && <span className={s.visitSvc}>{a.cancelRequestedAt ? `Запрос на отмену · ${a.title}` : a.title}</span>}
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
