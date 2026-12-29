import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError } from '../../data/contract';
import { COMPLAINT_MAX, type CabinetInfo, type CabinetPerson, type CabinetSlot } from '../../domain/cabinet';
import { formatKop } from '../../domain/money';
import { Button, Callout, Card, Loading, Steps, TextArea } from '../../ui';
import { BackButton, doctorOf, Problem, SlotPicker, whenText } from './shared';
import { useCabinet } from './client';
import s from './cabinet.module.css';

const STEPS = ['Что нужно', 'Время', 'Проверка'];

export function OfferList({ info, onPick }: { info: CabinetInfo; onPick: (offerId: string) => void }) {
  return (
    <div className={s.offers}>
      {info.offers.map((o) => (
        <button key={o.id} type="button" className={o.urgent ? `${s.offer} ${s.urgent}` : s.offer} onClick={() => onPick(o.id)}>
          <b>{o.title}</b>
          <span>{o.hint}</span>
          <span className={s.muted}>
            {o.durationMin} мин · {formatKop(o.priceKop)}
          </span>
        </button>
      ))}
    </div>
  );
}

export function BookVisit({ info, person, startWith = '', onBack, onDone }: { info: CabinetInfo; person: CabinetPerson; /** Услугу уже выбрали на предыдущем экране. */ startWith?: string; onBack: () => void; onDone: (text: string) => Promise<void> }) {
  const { api, scope } = useCabinet();
  const [step, setStep] = useState(startWith ? 1 : 0);
  const [offerId, setOfferId] = useState(startWith);
  const [slot, setSlot] = useState<CabinetSlot | null>(null);
  const [complaint, setComplaint] = useState('');
  const [tried, setTried] = useState(false);
  const offer = info.offers.find((o) => o.id === offerId);
  const slots = useQuery({ queryKey: [scope, 'slots', person.id, offerId], queryFn: () => api.slots({ personId: person.id, offerId }), enabled: Boolean(offer) });
  const book = useMutation({
    mutationFn: (at: CabinetSlot) => api.book({ personId: person.id, offerId, slot: at, complaint }),
    onSuccess: (v) => onDone(`${person.name}, запись на ${whenText(v.start)} создана`),
    onError: (e) => {
      if (!(e instanceof ApiError) || !['APPOINTMENT_OVERLAP', 'SELF_OVERLAP'].includes(e.code)) return;
      // Время увели, пока пациент заполнял: возвращаем к выбору, введённый текст остаётся.
      setSlot(null);
      setStep(1);
      void slots.refetch();
    },
  });
  const needText = Boolean(offer?.urgent) && !complaint.trim();

  return (
    <>
      <BackButton onClick={step === 0 || (startWith && step === 1) ? onBack : () => setStep(step - 1)}>{step === 0 ? 'К моим визитам' : 'Назад'}</BackButton>
      <h1>Запись: {person.name}</h1>
      <Steps label="Шаги записи" steps={STEPS} current={step} />
      {step === 0 && (
        <>
          <OfferList
            info={info}
            onPick={(id) => {
              if (id !== offerId) setSlot(null);
              setOfferId(id);
              book.reset();
              setStep(1);
            }}
          />
          <p className={s.muted}>Продолжаете лечение по плану? Срок следующего визита назначает врач, поэтому запишитесь по телефону: {info.clinicPhone}</p>
        </>
      )}
      {step === 1 && offer && (
        <>
          {offer.urgent && (
            <Callout tone="warn">
              <span>Если есть отёк, температура или боль не снимается таблеткой, не ждите записи и позвоните: {info.clinicPhone}</span>
            </Callout>
          )}
          {book.error && <Problem error={book.error} />}
          {slots.data ? (
            <SlotPicker
              days={slots.data}
              info={info}
              value={slot}
              onChange={(x) => {
                setSlot(x);
                book.reset();
              }}
            />
          ) : slots.error ? (
            <Problem error={slots.error} onRetry={() => void slots.refetch()} />
          ) : (
            <Loading what="Ищем свободное время" />
          )}
          {slot && (
            <div className={s.bar}>
              <span>{whenText(slot.start)}</span>
              <Button variant="primary" size="lg" onClick={() => setStep(2)}>
                Дальше
              </Button>
            </div>
          )}
        </>
      )}
      {step === 2 && offer && slot && (
        <Card>
          <div className={s.when}>{whenText(slot.start)}</div>
          <dl className={s.facts}>
            <dt>Пациент</dt>
            <dd>{person.name}</dd>
            <dt>Что нужно</dt>
            <dd>
              {offer.title}, {offer.durationMin} мин
            </dd>
            <dt>Врач</dt>
            <dd>
              {doctorOf(info, slot.doctorId)?.fullName}, {doctorOf(info, slot.doctorId)?.specialty}
            </dd>
            <dt>Адрес</dt>
            <dd>{info.clinicAddress}</dd>
            <dt>Стоимость</dt>
            <dd>{formatKop(offer.priceKop)}, оплата в клинике</dd>
          </dl>
          <TextArea
            label={offer.urgent ? 'Что беспокоит' : 'Что беспокоит, если есть жалобы'}
            hint="Увидят только врач и сотрудники клиники"
            rows={3}
            maxLength={COMPLAINT_MAX}
            value={complaint}
            onChange={(e) => setComplaint(e.target.value)}
            error={tried && needText ? 'Опишите, что беспокоит: врач подготовится к приёму' : undefined}
          />
          <p className={s.muted}>
            Возьмите паспорт. {person.child && 'С ребёнком должен прийти родитель или законный представитель. '}Перед первым приёмом придите на 15 минут раньше, чтобы оформить документы.
          </p>
          {book.error && <Problem error={book.error} />}
          <Button
            variant="primary"
            size="lg"
            block
            disabled={book.isPending}
            onClick={() => {
              setTried(true);
              if (!needText) book.mutate(slot);
            }}
          >
            {book.isPending ? 'Записываем…' : 'Записаться'}
          </Button>
        </Card>
      )}
    </>
  );
}
