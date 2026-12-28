import { useState } from 'react';
import { visitLengthProblem } from '../../domain/services';
import { Segmented, TextField } from '../../ui';
import s from './booking.module.css';

const PRESETS = [15, 30, 45, 60, 90];

/** Длительность визита: по умолчанию из услуги, уменьшить можно, увеличить нельзя (решение 28.12). */
export function DurationField({ value, limit, onChange }: { value: number; limit?: number; onChange: (minutes: number) => void }) {
  const [typing, setTyping] = useState(false);
  const presets = limit === undefined ? PRESETS : [...PRESETS.filter((x) => x < limit), limit];
  const other = typing || !presets.includes(value);
  return (
    <div>
      <div className={s.durRow}>
        <Segmented
          legend="Длительность"
          value={other ? 'other' : String(value)}
          onChange={(v) => {
            setTyping(v === 'other');
            if (v !== 'other') onChange(Number(v));
          }}
          options={[...presets.map((x) => ({ value: String(x), label: `${x} мин` })), { value: 'other', label: limit === undefined ? 'Другая' : 'Другая, короче' }]}
        />
        {other && (
          <TextField
            label="Минут"
            type="number"
            min={5}
            max={limit}
            step={5}
            value={value || ''}
            onChange={(e) => onChange(Number(e.target.value))}
            error={visitLengthProblem(value, limit)}
            className={s.customDur}
          />
        )}
      </div>
      {limit !== undefined && <span className={s.muted}>По прейскуранту {limit} мин. Визит можно сделать короче, но не длиннее.</span>}
    </div>
  );
}
