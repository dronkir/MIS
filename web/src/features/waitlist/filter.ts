import type { WaitlistItem } from '../../data/contract';
import { clinicParts } from '../../domain/time';
import type { Employee } from '../../domain/types';
import { topicOf } from './sort';

export interface WaitlistFilter {
  topic: string;
  taskType: string;
  specialty: string;
  /** id врача; ANY_DOCTOR — только те, кому подойдёт любой. */
  doctorId: string;
  /** Период: дата задачи не раньше и не позже. Можно задать только одну границу. */
  from: string;
  to: string;
  /** Для закрытых: BOOKED — записан на визит, иначе причина снятия. */
  outcome: string;
}

export const ANY_DOCTOR = 'any';
export const BOOKED = 'booked';

/** У открытой задачи важен день, на который нужна запись, у закрытой — когда её закрыли. */
export const dayOf = (w: WaitlistItem) => (w.closed ? clinicParts(w.closed.at).date : w.date);

const words = (s: string) => s.toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean);

/** К врачу подходят и его пациенты, и те, кому нужен любой врач его специализации: окно можно предложить всем. */
export function filterWaitlist(items: WaitlistItem[], f: WaitlistFilter, doctors: Employee[]): WaitlistItem[] {
  const doctor = doctors.find((d) => d.id === f.doctorId);
  const needles = words(f.topic);
  return items.filter((w) => {
    if (f.taskType && w.taskType !== f.taskType) return false;
    if (f.outcome && (f.outcome === BOOKED ? w.status !== 'booked' : w.closed?.reason !== f.outcome)) return false;
    if (f.specialty && w.specialty !== f.specialty) return false;
    if (f.doctorId === ANY_DOCTOR && w.doctorId) return false;
    if (doctor && w.doctorId !== doctor.id && (w.doctorId || w.specialty !== doctor.specialty)) return false;
    const day = dayOf(w);
    if ((f.from && day < f.from) || (f.to && day > f.to)) return false;
    // Порядок слов не важен: «пломба выпала» находит «Выпала пломба».
    const text = words([topicOf(w), w.note, w.closed?.comment].filter(Boolean).join(' ')).join(' ');
    return needles.every((n) => text.includes(n));
  });
}
