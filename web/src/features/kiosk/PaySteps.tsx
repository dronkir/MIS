import { useState } from 'react';
import { ApiError } from '../../data/contract';
import { kioskApi } from '../../data/kiosk';
import { DONE_SEC, type KioskBill, type KioskPayInput, type KioskReceipt, kioskTotal } from '../../domain/kiosk';
import { formatKop } from '../../domain/money';
import { InputScreen } from './InputScreen';
import s from './kiosk.module.css';
import { Message, useCountdown } from './screens';

type Method = KioskPayInput['method'];
type Step = { name: 'bill' } | { name: 'receipt'; method: Method } | { name: 'email'; method: Method } | { name: 'waiting'; method: Method } | { name: 'declined' | 'unknown' | 'cash' } | { name: 'paid'; text: string };

/** Оплата приёма: сумма, чек, банк. Второй раз с карты не списываем ни при каком сбое. */
export function PaySteps({ bill, phone, clinicPhone, busy, run, onLeave, onBook }: { bill: KioskBill; phone: string; clinicPhone: string; busy: boolean; run: (work: (stillHere: () => boolean) => Promise<void>) => void; onLeave: () => void; onBook: () => void }) {
  const [step, setStep] = useState<Step>({ name: 'bill' });
  const [withDebt, setWithDebt] = useState(true);
  const total = kioskTotal(bill, withDebt || bill.visitKop === 0);
  // Аванс закрыл сегодняшний приём, а долг пациент платить не стал: деньги не нужны.
  const byAdvance = total === 0;

  const pay = (method: Method, receipt: KioskReceipt) =>
    run(async (stillHere) => {
      setStep({ name: 'waiting', method });
      try {
        const r = await kioskApi.pay({ method, withDebt: withDebt || bill.visitKop === 0, expectedKop: total, receipt });
        if (!stillHere()) return;
        if (r.result === 'cancelled') setStep({ name: 'bill' });
        else if (r.result === 'paid') setStep({ name: 'paid', text: receiptText(receipt, r.receipt === 'later') });
        else setStep({ name: r.result });
      } catch (e) {
        // Связь пропала, пока шла оплата: списались деньги или нет, киоск не знает.
        if (!(e instanceof ApiError) || !['OFFLINE', 'SERVER'].includes(e.code)) throw e;
        if (stillHere()) setStep({ name: 'unknown' });
      }
    });

  switch (step.name) {
    case 'bill':
      return (
        <div className={`${s.step} ${s.center}`}>
          <h1>К оплате</h1>
          <div className={s.total}>{formatKop(total)}</div>
          {(bill.debtKop > 0 || bill.discountKop > 0 || bill.advanceKop > 0) && (
            <dl className={s.sums}>
              {bill.visitKop > 0 && <Sum label="Сегодняшний приём" kop={bill.visitKop} />}
              {bill.discountKop > 0 && <Sum label="Скидка" kop={-bill.discountKop} />}
              {bill.advanceKop > 0 && <Sum label="Из вашего аванса" kop={-bill.advanceKop} />}
              {bill.debtKop > 0 && <Sum label="Долг за прошлые приёмы" kop={bill.debtKop} off={!withDebt && bill.visitKop > 0} />}
            </dl>
          )}
          {bill.visitKop > 0 && bill.debtKop > 0 && (
            <button type="button" className={s.link} onClick={() => setWithDebt(!withDebt)}>
              {withDebt ? 'Оплатить только сегодняшний приём' : 'Оплатить вместе с долгом'}
            </button>
          )}
          {bill.discountPending && <p className={s.note}>Скидку ещё согласуют. Подождите пару минут и откройте оплату снова: после оплаты скидка не применится.</p>}
          {!bill.online ? (
            <p className={s.note}>Киоск сейчас не принимает карты: касса не на связи. Оплату примет ассистент.</p>
          ) : byAdvance ? (
            <button type="button" className={s.main} onClick={() => setStep({ name: 'receipt', method: 'advance' })}>
              Оплатить из аванса
            </button>
          ) : (
            <div className={s.pair}>
              <button type="button" className={s.main} onClick={() => setStep({ name: 'receipt', method: 'card' })}>
                Картой
              </button>
              <button type="button" className={s.main} onClick={() => setStep({ name: 'receipt', method: 'sbp' })}>
                По QR-коду (СБП)
              </button>
            </div>
          )}
          {!byAdvance && (
            <button
              type="button"
              className={s.second}
              disabled={busy}
              onClick={() =>
                run(async (stillHere) => {
                  await kioskApi.payCash();
                  if (stillHere()) setStep({ name: 'cash' });
                })
              }
            >
              {bill.online ? 'Наличными' : 'Позвать ассистента'}
            </button>
          )}
          <p className={s.hint}>Услуги и цены будут в чеке. Если сумма не та, что назвал врач, не платите и спросите у него.</p>
        </div>
      );
    case 'receipt':
      return (
        <div className={s.step}>
          <div className={s.ask}>
            <h1>Куда отправить чек?</h1>
          </div>
          <div className={s.choices}>
            <button type="button" className={s.choice} onClick={() => pay(step.method, { by: 'print' })}>
              Напечатать
            </button>
            <button type="button" className={s.choice} onClick={() => pay(step.method, { by: 'sms' })}>
              СМС на номер …{phone.slice(-5)}
            </button>
            <button type="button" className={s.choice} onClick={() => setStep({ name: 'email', method: step.method })}>
              На почту
            </button>
          </div>
          <button type="button" className={s.second} onClick={() => setStep({ name: 'bill' })}>
            Назад
          </button>
        </div>
      );
    case 'email':
      return (
        <InputScreen
          title="Ваша почта"
          hint="На неё придёт чек"
          pad="en"
          placeholder="name@mail.ru"
          mask={(v) => v.replace(/\s/g, '').toLowerCase().slice(0, 100)}
          check={(v) => (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(v) ? undefined : 'Проверьте адрес: нужны знак @ и точка')}
          onBack={() => setStep({ name: 'receipt', method: step.method })}
          onNext={(email) => pay(step.method, { by: 'email', email })}
        />
      );
    case 'waiting':
      return (
        <div className={`${s.step} ${s.center}`} role="status">
          <h1>{step.method === 'card' ? 'Приложите карту к терминалу' : step.method === 'sbp' ? 'Отсканируйте код камерой телефона' : 'Проводим оплату'}</h1>
          <div className={s.total}>{formatKop(total)}</div>
          {step.method === 'sbp' && <div className={s.qr}>Здесь будет QR-код банка</div>}
          <p className={s.lead}>{step.method === 'card' ? 'Дождитесь ответа банка, не уходите от экрана.' : step.method === 'sbp' ? 'Подтвердите оплату в приложении банка и дождитесь ответа здесь.' : ''}</p>
          {step.method !== 'advance' && (
            <button type="button" className={s.second} onClick={() => void kioskApi.payCancel().catch(() => undefined)}>
              Отменить оплату
            </button>
          )}
        </div>
      );
    case 'declined':
      return (
        <Message title="Банк отклонил оплату" text="Деньги не списаны. Попробуйте другую карту или другой способ.">
          <button type="button" className={s.main} onClick={() => setStep({ name: 'bill' })}>
            Попробовать ещё раз
          </button>
          <button type="button" className={s.second} onClick={onLeave}>
            Закончить
          </button>
        </Message>
      );
    case 'unknown':
      return <Checking clinicPhone={clinicPhone} onEnd={onLeave} />;
    case 'cash':
      return (
        <Message mark="ok" title="Ассистент примет оплату" text={`Приготовьте ${formatKop(total)} и подождите в холле. Ассистент пригласит вас к кассе в кабинете.`}>
          <Ok onEnd={onLeave} />
        </Message>
      );
    case 'paid':
      return (
        <Message mark="ok" title="Оплачено, спасибо!" text={step.text}>
          <div className={s.total}>{formatKop(total)}</div>
          <Ok onEnd={onLeave} />
          <button type="button" className={s.second} disabled={busy} onClick={onBook}>
            Записаться к врачу
          </button>
        </Message>
      );
  }
}

/** Банк не ответил. Главное здесь одно: не платить второй раз. */
export function Checking({ clinicPhone, onEnd }: { clinicPhone: string; onEnd: () => void }) {
  return (
    <Message title="Не платите второй раз" text="Банк не ответил вовремя, деньги могли списаться. Сотрудник клиники проверит оплату. Подождите в холле.">
      <p className={s.hint}>Если вам нужно уйти, позвоните нам позже: {clinicPhone}. Чек пришлём после проверки.</p>
      <button type="button" className={s.main} onClick={onEnd}>
        Понятно
      </button>
    </Message>
  );
}

function Ok({ onEnd }: { onEnd: () => void }) {
  const left = useCountdown(DONE_SEC, onEnd);
  return (
    <button type="button" className={s.main} onClick={onEnd}>
      Хорошо ({left})
    </button>
  );
}

function Sum({ label, kop, off }: { label: string; kop: number; off?: boolean }) {
  return (
    <div className={off ? s.off : undefined}>
      <dt>{label}</dt>
      <dd>{formatKop(kop)}</dd>
    </div>
  );
}

function receiptText(r: KioskReceipt, later: boolean): string {
  if (later) return 'Деньги получены. Чек задерживается, его пришлёт клиника. Второй раз платить не нужно.';
  if (r.by === 'print') return 'Заберите чек под экраном.';
  return r.by === 'sms' ? 'Чек придёт в СМС.' : `Чек придёт на ${r.email}.`;
}
