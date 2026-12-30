import type { WaitlistItem } from '../../data/contract';
import type { Employee } from '../../domain/types';
import { topicOf } from './sort';

export interface WaitlistFilter {
  topic: string;
  specialty: string;
  /** id врача; ANY_DOCTOR — только те, кому подойдёт любой. */
  doctorId: string;
  /** Период: дата задачи не раньше и не позже. Можно задать только одну границу. */
  from: string;
  to: string;
}

export const ANY_DOCTOR = 'any';

const words = (s: string) => s.toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean);

/** К врачу подходят и его пациенты, и те, кому нужен любой врач его специализации: окно можно предложить всем. */
export function filterWaitlist(items: WaitlistItem[], f: WaitlistFilter, doctors: Employee[]): WaitlistItem[] {
  const doctor = doctors.find((d) => d.id === f.doctorId);
  const needles = words(f.topic);
  return items.filter((w) => {
    if (f.specialty && w.specialty !== f.specialty) return false;
    if (f.doctorId === ANY_DOCTOR && w.doctorId) return false;
    if (doctor && w.doctorId !== doctor.id && (w.doctorId || w.specialty !== doctor.specialty)) return false;
    if ((f.from && w.date < f.from) || (f.to && w.date > f.to)) return false;
    // Порядок слов не важен: «пломба выпала» находит «Выпала пломба».
    const text = words([topicOf(w), w.note].filter(Boolean).join(' ')).join(' ');
    return needles.every((n) => text.includes(n));
  });
}
