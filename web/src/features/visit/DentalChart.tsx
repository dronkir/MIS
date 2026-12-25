import { LOWER_JAW, TOOTH_STATUS, TOOTH_STATUS_ORDER, UPPER_JAW } from '../../domain/dental';
import type { ToothStatus } from '../../domain/types';
import s from './visit.module.css';

interface Props {
  teeth: Partial<Record<number, ToothStatus>>;
  compareWith?: Partial<Record<number, ToothStatus>>;
  selected?: number;
  onSelect: (tooth: number) => void;
  onSetStatus?: (status: ToothStatus) => void;
  /** Зубы с невыполненными позициями плана лечения: рамка и пометка «в плане». */
  marked?: number[];
}

/** ЗФ-01: зубная формула FDI. Каждый зуб — кнопка ≥ 44 px, статус подписан текстом, а не только цветом. */
export function DentalChart({ teeth, compareWith, selected, onSelect, onSetStatus, marked = [] }: Props) {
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
        className={[s.tooth, s[`t_${st}`], selected === n && s.toothSelected, diff && s.toothChanged, inPlan && s.toothPlanned, (n === 11 || n === 41) && s.midline].filter(Boolean).join(' ')}
        aria-label={label}
        aria-pressed={selected === n}
        onClick={() => onSelect(n)}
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
      {onSetStatus && !selected && <span className={s.muted}>Выберите зуб, чтобы отметить его статус.</span>}
      {onSetStatus && selected && (
        <fieldset className={s.statusPicker}>
          <legend>Зуб {selected}: статус</legend>
          {TOOTH_STATUS_ORDER.map((k) => (
            <label key={k} className={`${s.statusOpt} ${s[`t_${k}`]}`}>
              <input type="radio" name="tooth-status" checked={statusOf(selected) === k} onChange={() => onSetStatus(k)} />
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
