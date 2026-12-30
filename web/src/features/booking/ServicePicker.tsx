import { useId, useState, type KeyboardEvent } from 'react';
import { controlClass } from '../../ui';
import s from './booking.module.css';

export interface ServiceOption {
  key: string;
  group: string;
  label: string;
  /** По чему ещё искать, кроме раздела и названия: код услуги. */
  search?: string;
  /** Длительность и цена, второй строкой. */
  note: string;
}

const SHOWN = 40;
/** «Лечение зубов» находится и по «лечение», и по «ЛЕЧЕНИЕ», а «ё» и «е» не различаются. */
const norm = (v: string) => v.toLowerCase().replaceAll('ё', 'е');

/** Услуга с поиском по названию: в прейскуранте их сотни, листать список с пациентом на линии некогда. */
export function ServicePicker({
  label,
  options,
  value,
  onChange,
  disabled,
  error,
  name = 'booking-service',
  limit = SHOWN,
}: {
  label: string;
  options: ServiceOption[];
  value: string;
  onChange: (key: string) => void;
  disabled?: boolean;
  error?: string;
  name?: string;
  /** Сколько строк показать сразу. В плане врач листает весь прейскурант. */
  limit?: number;
}) {
  const id = useId();
  const [q, setQ] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const selected = options.find((o) => o.key === value);
  const open = q !== null;
  const words = norm(q ?? '').trim().split(/\s+/).filter(Boolean);
  const found = options.filter((o) => words.every((w) => norm(`${o.group} ${o.label} ${o.search ?? ''}`).includes(w)));
  const list = found.slice(0, limit);

  const pick = (key: string) => {
    onChange(key);
    setQ(null);
  };
  const move = (to: number) => {
    const next = Math.min(Math.max(to, 0), list.length - 1);
    setActive(next);
    document.getElementById(`${id}-${next}`)?.scrollIntoView?.({ block: 'nearest' });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (open) move(active + (e.key === 'ArrowDown' ? 1 : -1));
      else setQ('');
    } else if (e.key === 'Enter' && open) {
      // Пока список открыт, Enter выбирает услугу, а не отправляет запись.
      e.preventDefault();
      const o = list[active];
      if (o) pick(o.key);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      setQ(null);
    }
  };

  return (
    <div className={s.picker}>
      <label htmlFor={id} className={s.label}>
        {label}
      </label>
      <input
        id={id}
        name={name}
        role="combobox"
        autoComplete="off"
        className={controlClass}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open && list[active] ? `${id}-${active}` : undefined}
        aria-invalid={error ? true : undefined}
        placeholder="Начните вводить: кариес, осмотр, удаление"
        value={q ?? selected?.label ?? ''}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
        }}
        onFocus={(e) => e.target.select()}
        onClick={() => !open && setQ('')}
        onBlur={() => setQ(null)}
        onKeyDown={onKey}
      />
      {!open && selected && <span className={s.muted}>{selected.note}</span>}
      {error && <span className={s.pickerError}>{error}</span>}
      {open && (
        <ul id={`${id}-list`} role="listbox" aria-label={label} className={s.options}>
          {list.map((o, i) => (
            <li key={o.key}>
              {o.group && o.group !== list[i - 1]?.group && <div className={s.optionGroup}>{o.group}</div>}
              <div
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                className={i === active ? `${s.option} ${s.optionActive}` : s.option}
                // mousedown, а не click: иначе поле раньше потеряет фокус и закроет список.
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(o.key);
                }}
              >
                <span>{o.label}</span>
                <span className={s.muted}>{o.note}</span>
              </div>
            </li>
          ))}
          {list.length === 0 && <li className={s.optionGroup}>Такой услуги нет. Проверьте название.</li>}
          {found.length > limit && <li className={s.optionGroup}>Ещё {found.length - limit}: уточните название.</li>}
        </ul>
      )}
    </div>
  );
}
