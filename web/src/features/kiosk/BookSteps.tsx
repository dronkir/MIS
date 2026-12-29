import { useState } from 'react';
import { ApiError } from '../../data/contract';
import { kioskApi } from '../../data/kiosk';
import type { CabinetDay, CabinetOffer, CabinetSlot } from '../../domain/cabinet';
import type { KioskBooker, KioskBookingInfo } from '../../domain/kiosk';
import { formatKop } from '../../domain/money';
import { clinicParts, formatDay, hhmm } from '../../domain/time';
import { InputScreen } from './InputScreen';
import s from './kiosk.module.css';
import { Message } from './screens';

const NAMES = [
  { field: 'lastName', title: 'Фамилия', childTitle: 'Фамилия ребёнка' },
  { field: 'firstName', title: 'Имя', childTitle: 'Имя ребёнка' },
  { field: 'middleName', title: 'Отчество', childTitle: 'Отчество ребёнка', optional: true },
  { field: 'representative', title: 'ФИО родителя', childTitle: 'ФИО родителя или законного представителя' },
] as const;
type Names = Record<(typeof NAMES)[number]['field'], string>;

type Step = 'consent' | 'names' | 'reminders' | 'offer' | 'day' | 'time' | 'review';

/** Запись к врачу (КИО-11). Услуги и пределы те же, что в кабинете на сайте, но первым предлагаем ближайшее свободное время; киоск только спрашивает по одному вопросу. */
export function BookSteps({
  booker,
  clinicPhone,
  today,
  busy,
  error,
  run,
  onLeave,
  onDone,
}: {
  booker: KioskBooker;
  clinicPhone: string;
  today: string;
  busy: boolean;
  error?: string;
  run: (work: (stillHere: () => boolean) => Promise<void>) => Promise<void>;
  onLeave: () => void;
  onDone: (start: string) => void;
}) {
  const [step, setStep] = useState<Step>('consent');
  const [nameAt, setNameAt] = useState(0);
  const [names, setNames] = useState<Names>({ lastName: '', firstName: '', middleName: '', representative: '' });
  const [info, setInfo] = useState<KioskBookingInfo | null>(null);
  const [offer, setOffer] = useState<CabinetOffer | null>(null);
  const [days, setDays] = useState<CabinetDay[]>([]);
  const [doctorId, setDoctorId] = useState('');
  const [date, setDate] = useState('');
  const [slot, setSlot] = useState<CabinetSlot | null>(null);
  /** Время увели, пока пациент заполнял. */
  const [taken, setTaken] = useState<string>();

  const asked = NAMES.filter((n) => n.field !== 'representative' || booker.minor);
  const doctor = (id: string) => info?.doctors.find((d) => d.id === id);

  const toOffers = () =>
    void run(async (stillHere) => {
      const x = await kioskApi.bookInfo();
      if (!stillHere()) return;
      setInfo(x);
      setStep('offer');
    });
  const addPerson = (reminders: boolean) =>
    void run(async (stillHere) => {
      const { representative, ...rest } = names;
      await kioskApi.bookPerson({ ...rest, representative: representative || undefined, reminders }, true);
      if (!stillHere()) return;
      const x = await kioskApi.bookInfo();
      if (!stillHere()) return;
      setInfo(x);
      setStep('offer');
    });
  const loadDays = async (o: CabinetOffer, stillHere: () => boolean) => {
    const x = await kioskApi.bookSlots(o.id);
    if (!stillHere()) return;
    setDays(x);
    setStep('day');
  };
  const pickOffer = (o: CabinetOffer) => {
    setOffer(o);
    setDoctorId('');
    setTaken(undefined);
    void run((stillHere) => loadDays(o, stillHere));
  };
  const book = () =>
    void run(async (stillHere) => {
      if (!offer || !slot) return;
      try {
        const { start } = await kioskApi.book({ offerId: offer.id, slot }, true);
        if (stillHere()) onDone(start);
      } catch (e) {
        if (!(e instanceof ApiError) || !['APPOINTMENT_OVERLAP', 'SELF_OVERLAP'].includes(e.code)) throw e;
        if (!stillHere()) return;
        setTaken(e.message);
        await loadDays(offer, stillHere);
      }
    });

  if (step === 'consent') {
    return (
      <Message title="Запись к врачу" text={booker.known ? 'Выберите, что нужно, день и время.' : 'Понадобится имя пациента, затем выберите день и время.'}>
        {booker.consent && (
          <p className={s.hint}>Нажимая «Согласен», вы разрешаете клинике обрабатывать введённые данные, в том числе сведения о здоровье, для записи и лечения. Письменное согласие вы подпишете перед приёмом.</p>
        )}
        <button type="button" className={s.main} disabled={busy} onClick={booker.known ? toOffers : () => setStep('names')}>
          {booker.consent ? 'Согласен, продолжить' : 'Продолжить'}
        </button>
        <button type="button" className={s.second} onClick={onLeave}>
          Не записываться
        </button>
      </Message>
    );
  }

  if (step === 'names') {
    const n = asked[nameAt];
    const optional = 'optional' in n;
    return (
      <InputScreen
        key={n.field}
        title={booker.minor ? n.childTitle : n.title}
        hint={optional ? 'Если есть' : undefined}
        pad="ru"
        initial={names[n.field]}
        optional={optional}
        check={(v) => (v ? undefined : 'Заполните поле')}
        onBack={() => (nameAt > 0 ? setNameAt(nameAt - 1) : setStep('consent'))}
        onNext={(v) => {
          setNames({ ...names, [n.field]: v });
          if (nameAt + 1 < asked.length) setNameAt(nameAt + 1);
          else setStep('reminders');
        }}
      />
    );
  }

  if (step === 'reminders') {
    return (
      <div className={s.step}>
        <div className={s.ask}>
          <h1>Напомнить о визите по SMS?</h1>
          <p className={s.hint}>Нажимая «Да», вы соглашаетесь получать напоминания о визитах</p>
          <p className={s.error} role="alert">
            {error}
          </p>
        </div>
        <div className={s.choices}>
          <button type="button" className={s.choice} disabled={busy} onClick={() => addPerson(true)}>
            Да, напомнить
          </button>
          <button type="button" className={s.choice} disabled={busy} onClick={() => addPerson(false)}>
            Нет
          </button>
        </div>
        <Back onClick={() => setStep('names')} />
      </div>
    );
  }

  if (step === 'offer' && info) {
    return (
      <div className={s.step}>
        <div className={s.ask}>
          <h1>Что вам нужно?</h1>
          <p className={s.hint}>Продолжаете лечение? Срок следующего визита назначает врач.</p>
        </div>
        <div className={`${s.scroll} ${s.offers}`}>
          {info.offers.map((o) => (
            <button key={o.id} type="button" className={s.offer} disabled={busy} onClick={() => pickOffer(o)}>
              <b>{o.title}</b>
              <b>{formatKop(o.priceKop)}</b>
              <span>{o.hint}</span>
              <span>{o.durationMin} мин</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (step === 'day' && offer) {
    const doctors = [...new Set(days.flatMap((d) => d.slots.map((x) => x.doctorId)))];
    // Пациент уже здесь: чаще всего ему нужно самое раннее время, поэтому оно одной кнопкой.
    const nearest = days
      .flatMap((d) => d.slots)
      .filter((x) => !doctorId || x.doctorId === doctorId)
      .sort((a, b) => a.start.localeCompare(b.start))[0];
    const open = days.filter((d) => d.slots.some((x) => !doctorId || x.doctorId === doctorId));
    if (days.length === 0) {
      return (
        <Message title="Свободного времени на ближайший месяц нет" text={`Позвоните, и вас внесут в лист ожидания: ${clinicPhone}`}>
          <button type="button" className={s.main} onClick={() => setStep('offer')}>
            Выбрать другое
          </button>
          <button type="button" className={s.second} onClick={onLeave}>
            Закончить
          </button>
        </Message>
      );
    }
    return (
      <div className={s.step}>
        <div className={s.ask}>
          <h1>Когда вам удобно?</h1>
          {taken && (
            <p className={s.note} role="alert">
              {taken}
            </p>
          )}
        </div>
        {doctors.length > 1 && (
          <div className={s.chips} role="group" aria-label="Врач">
            {['', ...doctors].map((id) => (
              <button key={id} type="button" className={id === doctorId ? `${s.chip} ${s.on}` : s.chip} aria-pressed={id === doctorId} onClick={() => setDoctorId(id)}>
                {id ? `${shortName(doctor(id)?.fullName ?? '')}, ${doctor(id)?.specialty}` : 'Любой врач'}
              </button>
            ))}
          </div>
        )}
        {nearest && (
          <button
            type="button"
            className={s.offer}
            onClick={() => {
              setDate('');
              setSlot(nearest);
              setTaken(undefined);
              setStep('review');
            }}
          >
            <b>Ближайшее время</b>
            <b>
              {clinicParts(nearest.start).date === today ? 'Сегодня' : formatDay(clinicParts(nearest.start).date)}, {hhmm(nearest.start)}
            </b>
            <span>{shortName(doctor(nearest.doctorId)?.fullName ?? '')}, {doctor(nearest.doctorId)?.specialty}</span>
          </button>
        )}
        <div className={s.scroll}>
          <div className={s.grid} role="group" aria-label="День">
            {open.map((d) => {
              const [weekday, day] = formatDay(d.date).split(', ');
              return (
                <button
                  key={d.date}
                  type="button"
                  className={s.cell}
                  onClick={() => {
                    setDate(d.date);
                    setTaken(undefined);
                    setStep('time');
                  }}
                >
                  <small>{d.date === today ? 'Сегодня' : weekday}</small>
                  {/* «февраля» в кнопку не помещается. */}
                  {day.replace(/( \S{3})\S*/, '$1')}
                </button>
              );
            })}
          </div>
        </div>
        <Back onClick={() => setStep('offer')} />
      </div>
    );
  }

  if (step === 'time' && offer) {
    const slots = days.find((d) => d.date === date)?.slots.filter((x) => !doctorId || x.doctorId === doctorId) ?? [];
    return (
      <div className={s.step}>
        <div className={s.ask}>
          <h1>{formatDay(date)}</h1>
          <p className={s.hint}>Выберите время</p>
        </div>
        <div className={s.scroll}>
          {[...new Set(slots.map((x) => x.doctorId))].map((id) => (
            <section key={id} className={s.ask} aria-label={doctor(id)?.fullName}>
              <p>
                <b>{doctor(id)?.fullName}</b>, {doctor(id)?.specialty}
              </p>
              <div className={s.grid}>
                {slots
                  .filter((x) => x.doctorId === id)
                  .map((x) => (
                    <button
                      key={x.start}
                      type="button"
                      className={s.cell}
                      onClick={() => {
                        setSlot(x);
                        setStep('review');
                      }}
                    >
                      {hhmm(x.start)}
                    </button>
                  ))}
              </div>
            </section>
          ))}
        </div>
        <Back onClick={() => setStep('day')} />
      </div>
    );
  }

  if (step === 'review' && offer && slot) {
    const d = doctor(slot.doctorId);
    return (
      <div className={s.step}>
        <div className={s.ask}>
          <h1>Проверьте запись</h1>
        </div>
        <dl className={s.facts}>
          <dt>Когда</dt>
          <dd>
            {formatDay(clinicParts(slot.start).date)}, {hhmm(slot.start)}
          </dd>
          <dt>Что</dt>
          <dd>
            {offer.title}, {offer.durationMin} мин
          </dd>
          <dt>Врач</dt>
          <dd>
            {d?.fullName}, {d?.specialty}
          </dd>
          <dt>Стоимость</dt>
          <dd>{formatKop(offer.priceKop)}, оплата в клинике</dd>
        </dl>
        {booker.minor && <p className={s.hint}>С ребёнком должен прийти родитель или законный представитель.</p>}
        <p className={s.error} role="alert">
          {error}
        </p>
        <div className={s.actions}>
          <button type="button" className={s.second} disabled={busy} onClick={() => setStep(date ? 'time' : 'day')}>
            Назад
          </button>
          <button type="button" className={s.main} disabled={busy} onClick={book}>
            {busy ? 'Записываем…' : 'Записаться'}
          </button>
        </div>
      </div>
    );
  }
  return null;
}

function Back({ onClick }: { onClick: () => void }) {
  return (
    <div className={s.actions}>
      <button type="button" className={s.second} onClick={onClick}>
        Назад
      </button>
    </div>
  );
}

const shortName = (full: string) => {
  const [last, ...rest] = full.split(' ');
  return `${last} ${rest.map((x) => `${x[0]}.`).join(' ')}`;
};
