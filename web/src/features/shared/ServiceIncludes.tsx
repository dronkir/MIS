import { useId, useState } from 'react';
import s from './ServiceIncludes.module.css';

/**
 * Состав составной услуги «под ключ».
 *
 * Правило: в план и приём добавляется сама услуга одной строкой и одной ценой.
 * Что в неё входит — не отдельные позиции и не тарифицируется: на экране раскрывается
 * по кнопке, а при печати документа выводится в отдельном столбце «Что входит в услугу».
 */
export function useIncludesToggle(initial = false) {
  const [open, setOpen] = useState(initial);
  const id = useId();
  return { open, id, toggle: () => setOpen((v) => !v) };
}

export function IncludesToggle({ items, open, controls, onToggle, serviceName }: { items?: string[]; open: boolean; controls: string; onToggle: () => void; serviceName: string }) {
  if (!items || items.length === 0) return null;
  return (
    <button type="button" className={`${s.toggle} no-print`} aria-expanded={open} aria-controls={controls} aria-label={`${open ? 'Скрыть' : 'Показать'} состав: ${serviceName}`} onClick={onToggle}>
      <span aria-hidden="true" className={s.chevron} data-open={open} />
      Что входит ({items.length})
    </button>
  );
}

export function IncludesList({ items, id, className }: { items?: string[]; id?: string; className?: string }) {
  if (!items || items.length === 0) return null;
  return (
    <ul id={id} className={`${s.list} ${className ?? ''}`}>
      {items.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
}

/** Ячейка, которая видна только при печати: столбец «Что входит в услугу». */
export const printOnlyClass = s.printOnly;
export const screenOnlyClass = 'no-print';
