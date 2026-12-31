import type { WaitlistItem } from '../../data/contract';

export type WaitlistSort = 'date' | 'topic' | 'specialty' | 'doctor';

export const WAITLIST_SORTS: { value: WaitlistSort; label: string; caption: string }[] = [
  { value: 'date', label: 'По дате', caption: 'по дате' },
  { value: 'topic', label: 'По теме (жалобе)', caption: 'по теме обращения' },
  { value: 'specialty', label: 'По специализации', caption: 'по специализации' },
  { value: 'doctor', label: 'По врачу', caption: 'по врачу' },
];

export const parseWaitlistSort = (v: string | null): WaitlistSort => WAITLIST_SORTS.find((o) => o.value === v)?.value ?? 'date';

/** Тема обращения: жалоба, а после отмены визита — услуга, на которую пациент был записан. */
export const topicOf = (w: WaitlistItem) => w.complaint?.trim() || w.cancelledVisit?.title;

const ru = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

const KEY: Record<Exclude<WaitlistSort, 'date'>, (w: WaitlistItem) => string | undefined> = {
  topic: topicOf,
  specialty: (w) => w.specialty,
  doctor: (w) => w.doctorName,
};

/** Открытые — в порядке очереди, закрытые — свежие сверху. */
const byQueue = (a: WaitlistItem, b: WaitlistItem) =>
  (a.closed && b.closed && Date.parse(b.closed.at) - Date.parse(a.closed.at)) || a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt);

/** По алфавиту; пустые значения («любой врач», тема не указана) в конце. Внутри одинаковых — очередь по дате. */
export function sortWaitlist(items: WaitlistItem[], sort: WaitlistSort): WaitlistItem[] {
  if (sort === 'date') return [...items].sort(byQueue);
  const key = KEY[sort];
  return [...items].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (!x || !y) return Number(!x) - Number(!y) || byQueue(a, b);
    return ru.compare(x, y) || byQueue(a, b);
  });
}
