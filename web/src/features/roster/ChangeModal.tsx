import { useState } from 'react';
import { api } from '../../data/api';
import { ApiError, type RosterView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import {
  ABSENCES,
  type AbsenceKind,
  cellText,
  CORRECTION_REASONS,
  cycleDates,
  monthDates,
  OTHER_REASON,
  outdatedPosition,
  type RosterCellInput,
  sameCell,
  SHIFT_TEMPLATES,
  type WorkShift,
} from '../../domain/roster';
import { formatDay, formatMonth, weekdayMon0 } from '../../domain/time';
import type { Room } from '../../domain/types';
import { Button, Callout, Modal, Segmented, SelectField, TextField, useToast } from '../../ui';
import shared from '../shared/backoffice.module.css';
import s from './roster.module.css';

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
type Kind = 'work' | 'off' | AbsenceKind;

const toInput = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const fromInput = (v: string) => {
  const [h, m] = v.split(':').map(Number);
  return h * 60 + m;
};

/** Один день (day задан) или сразу несколько. Правила одни и те же, меняется только выбор дат. */
export function ChangeModal({ view, rooms, day, onClose }: { view: RosterView; rooms: Room[]; day?: { employeeId: string; date: string }; onClose: () => void }) {
  const toast = useToast();
  const { month } = view.period;
  const approved = view.period.status === 'approved';
  const dates = monthDates(month);
  const people = view.rows.filter((r) => !r.dismissedAt || r.employeeId === day?.employeeId);

  const [employeeId, setEmployeeId] = useState(day?.employeeId ?? people[0]?.employeeId ?? '');
  const row = view.rows.find((r) => r.employeeId === employeeId);
  const current = day && row?.days[day.date];

  const [kind, setKind] = useState<Kind>(day ? (current?.kind ?? 'off') : 'work');
  const [shifts, setShifts] = useState<WorkShift[]>(current?.kind === 'work' ? current.shifts : SHIFT_TEMPLATES[0].shifts);
  const [mode, setMode] = useState<'week' | 'cycle'>('week');
  const [weekdays, setWeekdays] = useState([0, 1, 2, 3, 4]);
  const [from, setFrom] = useState(dates[0]);
  const [to, setTo] = useState(dates[dates.length - 1]);
  const [cycle, setCycle] = useState({ on: 2, off: 2 });
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  /** Предупреждение сервера: без врача останутся записанные пациенты. */
  const [visitsWarning, setVisitsWarning] = useState<string>();
  const change = useOperationalMutation(api.changeRoster);

  const withRooms = row?.position === 'doctor' || row?.position === 'assistant';
  const picked = day ? [day.date] : mode === 'week' ? dates.filter((d) => d >= from && d <= to && weekdays.includes(weekdayMon0(d))) : cycleDates(from, to, cycle.on, cycle.off);
  const cell: RosterCellInput | null = kind === 'off' ? null : kind === 'work' ? { kind, shifts } : { kind };

  const problem =
    picked.length === 0
      ? 'Выберите дни.'
      : kind === 'work' && row?.position === 'doctor' && shifts.some((x) => !x.roomId)
        ? 'Укажите кабинет врача.'
        : day && sameCell(current, cell) && !(row && outdatedPosition(current, row.position))
          ? 'Измените смену или отсутствие.'
          : approved && !reason
            ? 'Укажите причину.'
            : approved && reason === OTHER_REASON && !comment.trim()
              ? 'Напишите, что произошло.'
              : undefined;

  /** Любая правка формы снимает подтверждение: оно относилось к прежнему варианту. */
  const touch = () => setVisitsWarning(undefined);
  const patchShift = (i: number, patch: Partial<WorkShift>) => {
    touch();
    setShifts((list) => list.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  };
  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? '';

  const submit = () =>
    change.mutate(
      { month, employeeId, dates: picked, cell, reason: approved ? reason : undefined, comment: approved ? comment : undefined, confirmVisits: Boolean(visitsWarning) },
      {
        onSuccess: ({ changed }) => {
          toast.notify(approved ? `Табель изменён, причина сохранена. Дней: ${changed}.` : `График изменён. Дней: ${changed}.`);
          onClose();
        },
        onError: (e) => (e instanceof ApiError && e.code === 'VISITS_AFFECTED' ? setVisitsWarning(e.message) : toast.fail(e)),
      },
    );

  return (
    <Modal open title={day ? `${row?.name}: ${formatDay(day.date)}` : `${approved ? 'Изменить дни' : 'Заполнить дни'}: ${formatMonth(`${month}-01`)}`} onClose={onClose}>
      {day && approved && <p className={s.note}>По плану: {cellText(row?.plan[day.date], roomName)}</p>}

      {!day && (
        <>
          <SelectField
            label="Сотрудник"
            value={employeeId}
            onChange={(e) => {
              touch();
              setEmployeeId(e.target.value);
            }}
          >
            {people.map((r) => (
              <option key={r.employeeId} value={r.employeeId}>
                {r.name}, {r.positionText.toLowerCase()}
              </option>
            ))}
          </SelectField>
          <div className={s.row}>
            <TextField label="С" type="date" min={dates[0]} max={to} value={from} onChange={(e) => { touch(); setFrom(e.target.value || dates[0]); }} />
            <TextField label="По" type="date" min={from} max={dates[dates.length - 1]} value={to} onChange={(e) => { touch(); setTo(e.target.value || dates[dates.length - 1]); }} />
          </div>
          <Segmented
            legend="Какие дни"
            value={mode}
            onChange={(v) => { touch(); setMode(v); }}
            options={[
              { value: 'week', label: 'По дням недели' },
              { value: 'cycle', label: 'Через выходные (2/2)' },
            ]}
          />
          {mode === 'week' ? (
            <fieldset className={s.weekdays}>
              <legend className="visually-hidden">Дни недели</legend>
              {WEEKDAYS.map((label, i) => (
                <label key={label}>
                  <input
                    type="checkbox"
                    checked={weekdays.includes(i)}
                    onChange={(e) => {
                      touch();
                      setWeekdays((w) => (e.target.checked ? [...w, i] : w.filter((x) => x !== i)));
                    }}
                  />{' '}
                  {label}
                </label>
              ))}
            </fieldset>
          ) : (
            <div className={s.row}>
              {(['on', 'off'] as const).map((k) => (
                <TextField
                  key={k}
                  label={k === 'on' ? 'Рабочих дней подряд' : 'Выходных подряд'}
                  type="number"
                  min={1}
                  max={7}
                  value={cycle[k]}
                  onChange={(e) => { touch(); setCycle((c) => ({ ...c, [k]: Math.min(7, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })); }}
                />
              ))}
            </div>
          )}
        </>
      )}

      <SelectField
        label={day ? 'Что в этот день' : 'Что в эти дни'}
        value={kind}
        onChange={(e) => {
          touch();
          setKind(e.target.value as Kind);
        }}
      >
        <option value="work">Работа</option>
        <option value="off">Выходной</option>
        {(Object.keys(ABSENCES) as AbsenceKind[]).map((k) => (
          <option key={k} value={k}>
            {ABSENCES[k].label}
          </option>
        ))}
      </SelectField>

      {kind === 'work' && (
        <>
          <div className={shared.formActions}>
            {SHIFT_TEMPLATES.map((t) => (
              <Button
                key={t.label}
                onClick={() => {
                  touch();
                  setShifts((list) => t.shifts.map((x) => ({ ...x, roomId: list[0]?.roomId })));
                }}
              >
                {t.label}
              </Button>
            ))}
          </div>
          {shifts.map((x, i) => (
            <div key={i} className={s.row}>
              <TextField label="Начало" type="time" step={900} value={toInput(x.from)} onChange={(e) => e.target.value && patchShift(i, { from: fromInput(e.target.value) })} />
              <TextField label="Конец" type="time" step={900} value={toInput(x.to)} onChange={(e) => e.target.value && patchShift(i, { to: fromInput(e.target.value) })} />
              {withRooms && (
                <SelectField label={row?.position === 'doctor' ? 'Кабинет *' : 'Кабинет'} value={x.roomId ?? ''} onChange={(e) => patchShift(i, { roomId: e.target.value || undefined })}>
                  <option value="">Не выбран</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </SelectField>
              )}
              {shifts.length > 1 && (
                <Button variant="ghost" aria-label={`Убрать интервал ${i + 1}`} onClick={() => { touch(); setShifts((list) => list.filter((_, n) => n !== i)); }}>
                  Убрать
                </Button>
              )}
            </div>
          ))}
          {shifts.length < 2 && (
            <div className={shared.formActions}>
              <Button variant="ghost" onClick={() => { touch(); setShifts((list) => [...list, { from: 960, to: 1320, roomId: list[0]?.roomId }]); }}>
                + Второй интервал
              </Button>
              <span className={s.note}>Обед задавайте разрывом между интервалами: он в часы не входит.</span>
            </div>
          )}
        </>
      )}

      {approved && (
        <div className={s.row}>
          <SelectField
            label="Причина *"
            value={reason}
            onChange={(e) => {
              touch();
              setReason(e.target.value);
            }}
          >
            <option value="">Выберите</option>
            {CORRECTION_REASONS.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </SelectField>
          <TextField label={reason === OTHER_REASON ? 'Комментарий *' : 'Комментарий'} value={comment} onChange={(e) => setComment(e.target.value)} />
        </div>
      )}

      {visitsWarning && (
        <Callout tone="danger" role="alert">
          {visitsWarning}
        </Callout>
      )}
      <div className={shared.formActions}>
        <Button variant={visitsWarning ? 'danger' : 'primary'} disabled={Boolean(problem) || change.isPending} onClick={submit}>
          {visitsWarning ? 'Всё равно сохранить' : day ? 'Сохранить' : `Сохранить, дней: ${picked.length}`}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
        {problem && <span className={s.note}>{problem}</span>}
      </div>
    </Modal>
  );
}
