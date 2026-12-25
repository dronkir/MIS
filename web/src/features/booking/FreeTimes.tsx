import type { FreeSlot } from '../../domain/schedule';
import { clinicParts, hhmm } from '../../domain/time';
import type { Employee } from '../../domain/types';
import { Callout, experienceText } from '../../ui';
import w from './wizard.module.css';

const PARTS = [
  { label: 'Утро', until: 12 },
  { label: 'День', until: 17 },
  { label: 'Вечер', until: 24 },
];

/** Свободное время дня: по врачам, внутри — утро, день, вечер. */
export function FreeTimes({
  slots,
  selected,
  doctors,
  roomName,
  today,
  onSlot,
}: {
  slots: FreeSlot[];
  selected: FreeSlot | null;
  doctors: Employee[];
  roomName: (id: string) => string;
  today: string;
  onSlot: (slot: FreeSlot) => void;
}) {
  if (slots.length === 0) {
    return (
      <Callout tone="warn" title="Свободного времени в этот день не осталось">
        <span>Выберите другой день.</span>
      </Callout>
    );
  }
  const ids = [...new Set(slots.map((x) => x.doctorId))];
  return (
    <div className={w.doctors}>
      {ids.map((id) => {
        const doctor = doctors.find((d) => d.id === id);
        const own = slots.filter((x) => x.doctorId === id);
        return (
          <section key={id} className={w.doctor} aria-label={doctor?.fullName}>
            <div>
              <b>{doctor?.fullName}</b>
              <div className={w.note}>
                {doctor?.specialty}, {experienceText(doctor?.practiceSince, today)} · {[...new Set(own.map((x) => roomName(x.roomId)))].join(', ')}
              </div>
              {doctor?.bio && <div className={w.note}>{doctor.bio}</div>}
            </div>
            {PARTS.map((p, i) => {
              const from = i === 0 ? 0 : PARTS[i - 1].until;
              const list = own.filter((x) => {
                const { hh } = clinicParts(x.start);
                return hh >= from && hh < p.until;
              });
              if (list.length === 0) return null;
              return (
                <div key={p.label} className={w.part}>
                  <span className={w.label}>{p.label}</span>
                  <div className={w.times}>
                    {list.map((x) => {
                      const on = selected?.start === x.start && selected.roomId === x.roomId;
                      return (
                        <button key={`${x.start}-${x.roomId}`} type="button" className={on ? `${w.time} ${w.selected}` : w.time} aria-pressed={on} onClick={() => onSlot(x)}>
                          {hhmm(x.start)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
