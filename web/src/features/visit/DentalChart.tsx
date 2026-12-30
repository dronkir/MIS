import { LOWER_JAW, TOOTH_STATUS, TOOTH_STATUS_ORDER, UPPER_JAW } from '../../domain/dental';
import { teethText } from '../../domain/plan';
import type { ToothStatus } from '../../domain/types';
import { Button } from '../../ui';
import s from './visit.module.css';

interface Props {
  teeth: Partial<Record<number, ToothStatus>>;
  compareWith?: Partial<Record<number, ToothStatus>>;
  /** Выбранные зубы. Нажатие на зуб добавляет его к выбору или убирает. */
  selected: number[];
  onToggle: (tooth: number) => void;
  onClear: () => void;
  onSetStatus?: (status: ToothStatus) => void;
  /** Зубы с невыполненными позициями плана лечения: рамка и пометка «в плане». */
  marked?: number[];
}

/** ЗФ-01: зубная формула FDI. Каждый зуб — кнопка ≥ 44 px, статус подписан текстом, а не только цветом. */
export function DentalChart({ teeth, compareWith, selected, onToggle, onClear, onSetStatus, marked = [] }: Props) {
  const statusOf = (n: number): ToothStatus => teeth[n] ?? 'H';
  const changed = (n: number) => compareWith !== undefined && (compareWith[n] ?? 'H') !== statusOf(n);

  const renderTooth = (n: number, lower: boolean) => {
    const st = statusOf(n);
    const meta = TOOTH_STATUS[st];
    const diff = changed(n);
    const inPlan = marked.includes(n);
    const label = `Зуб ${n}: ${meta.name}${diff ? `, было: ${TOOTH_STATUS[compareWith![n] ?? 'H'].name}` : ''}${inPlan ? ', есть в плане лечения' : ''}`;
    return (
      <button
        key={n}
        type="button"
        className={[s.tooth, s[`t_${st}`], selected.includes(n) && s.toothSelected, diff && s.toothChanged, inPlan && s.toothPlanned, (n === 11 || n === 41) && s.midline].filter(Boolean).join(' ')}
        aria-label={label}
        aria-pressed={selected.includes(n)}
        onClick={() => onToggle(n)}
      >
        {lower ? (
          <>
            <span className={s.toothCode}>{meta.code || '·'}</span>
            <span className={s.toothNum}>{n}</span>
          </>
        ) : (
          <>
            <span className={s.toothNum}>{n}</span>
            <span className={s.toothCode}>{meta.code || '·'}</span>
          </>
        )}
      </button>
    );
  };

  return (
    <div className={s.chart}>
      <div className={s.jaw} role="group" aria-label="Верхняя челюсть">
        {UPPER_JAW.map((n) => renderTooth(n, false))}
      </div>
      <div className={s.occlusal} aria-hidden="true" />
      <div className={s.jaw} role="group" aria-label="Нижняя челюсть">
        {LOWER_JAW.map((n) => renderTooth(n, true))}
      </div>
      {selected.length > 0 && (
        <div className={s.picked}>
          <span>
            {selected.length === 1 ? 'Выбран зуб' : `Выбрано зубов: ${selected.length}.`} <b>{teethText(selected)}</b>
          </span>
          <Button variant="ghost" onClick={onClear}>
            Снять выбор
          </Button>
        </div>
      )}
      {onSetStatus && selected.length === 0 && <span className={s.muted}>Выберите один или несколько зубов, чтобы отметить их статус.</span>}
      {onSetStatus && selected.length > 0 && (
        <fieldset className={s.statusPicker}>
          <legend>{selected.length === 1 ? `Зуб ${selected[0]}: статус` : `Статус для зубов ${teethText(selected)}`}</legend>
          {TOOTH_STATUS_ORDER.map((k) => (
            <label key={k} className={`${s.statusOpt} ${s[`t_${k}`]}`}>
              <input type="radio" name="tooth-status" checked={selected.every((n) => statusOf(n) === k)} onChange={() => onSetStatus(k)} />
              <span>
                {TOOTH_STATUS[k].code || '✓'} · {TOOTH_STATUS[k].name}
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
