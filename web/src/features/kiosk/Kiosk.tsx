import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../data/contract';
import { kioskApi } from '../../data/kiosk';
import { BOOKED_SEC, DONE_SEC, IDLE_SEC, IDLE_WARN_SEC, type KioskBill, type KioskBooker, type KioskNeeds, type KioskVisit } from '../../domain/kiosk';
import { checkBirthDate, maskDate, maskPhone, phoneDigits, phoneError } from '../../domain/masks';
import { clinicParts, formatDay, formatDayMonth, hhmm } from '../../domain/time';
import logo from '../../ui/clinic-logo.jpg';
import { BookSteps } from './BookSteps';
import { DataSteps } from './DataSteps';
import { HealthSteps } from './HealthSteps';
import { InputScreen } from './InputScreen';
import s from './kiosk.module.css';
import { Checking, PaySteps } from './PaySteps';
import { Message, useCountdown } from './screens';

type Step =
  | { name: 'welcome' }
  | { name: 'phone' }
  | { name: 'birth' }
  | { name: 'pick'; visits: KioskVisit[] }
  | { name: 'not_found' }
  | { name: 'book'; booker: KioskBooker }
  | { name: 'booked'; start: string }
  | { name: 'pay'; bill: KioskBill }
  | { name: 'no_bill' | 'checking' }
  | { name: 'consent' }
  | { name: 'data' }
  | { name: 'health_offer' }
  | { name: 'health' }
  | { name: 'done'; start: string; papers: boolean }
  | { name: 'stop'; title: string; text: string };

/** Путь пациента. Правила те же, что у администратора на приходе; киоск только спрашивает по одному вопросу. */
export function Kiosk({ now, today, clinicPhone }: { now: string; today: string; clinicPhone: string }) {
  const [step, setStep] = useState<Step>({ name: 'welcome' });
  /** Зачем пришёл: отметиться, записаться к врачу или заплатить. Телефон и дату рождения спрашиваем всегда. */
  const [goal, setGoal] = useState<'arrive' | 'book' | 'pay'>('arrive');
  const [phone, setPhone] = useState('');
  const [birth, setBirth] = useState('');
  const [needs, setNeeds] = useState<KioskNeeds | null>(null);
  const [sex, setSex] = useState<'М' | 'Ж' | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** Номер посещения: ответ сервера, пришедший после сброса, не должен попасть следующему пациенту. */
  const visitNo = useRef(0);

  const reset = useCallback(() => {
    visitNo.current += 1;
    setStep({ name: 'welcome' });
    setGoal('arrive');
    setPhone('');
    setBirth('');
    setNeeds(null);
    setSex('');
    setBusy(false);
    setError(undefined);
    void kioskApi.finish().catch(() => undefined);
  }, []);

  const run = async (work: (stillHere: () => boolean) => Promise<void>) => {
    const no = visitNo.current;
    const stillHere = () => visitNo.current === no;
    setBusy(true);
    setError(undefined);
    try {
      await work(stillHere);
    } catch (e) {
      if (!stillHere()) return;
      if (e instanceof ApiError && e.code === 'VALIDATION') setError(e.message);
      else if (e instanceof ApiError && !['OFFLINE', 'SERVER'].includes(e.code)) setStep({ name: 'stop', title: 'Не получилось', text: e.message });
      else setStep({ name: 'stop', title: 'Киоск временно не работает', text: 'Попробуйте ещё раз через несколько минут.' });
    } finally {
      if (stillHere()) setBusy(false);
    }
  };

  const finish = async (stillHere: () => boolean) => {
    const r = await kioskApi.result();
    if (stillHere()) setStep({ name: 'done', ...r });
  };
  const toDone = () => void run(finish);
  const checkIn = async (id: string, stillHere: () => boolean) => {
    const n = await kioskApi.checkIn(id);
    if (!stillHere()) return;
    setNeeds(n);
    setSex(n.sex);
    if (n.consent && (n.data.length > 0 || n.health)) setStep({ name: 'consent' });
    else if (n.data.length > 0) setStep({ name: 'data' });
    else if (n.health) setStep({ name: 'health_offer' });
    else await finish(stillHere);
  };
  const identify = (birthDate: string) =>
    void run(async (stillHere) => {
      const visits = await kioskApi.identify(phone, birthDate);
      if (!stillHere()) return;
      if (visits.length === 0) setStep({ name: 'not_found' });
      else if (visits.length === 1) await checkIn(visits[0].id, stillHere);
      else setStep({ name: 'pick', visits });
    });

  const startBooking = (birthDate: string) =>
    void run(async (stillHere) => {
      const booker = await kioskApi.bookIdentify(phone, birthDate);
      if (stillHere()) setStep({ name: 'book', booker });
    });
  const startPay = (birthDate: string) =>
    void run(async (stillHere) => {
      const r = await kioskApi.payIdentify(phone, birthDate);
      if (!stillHere()) return;
      if (r.state === 'bill') setStep({ name: 'pay', bill: r.bill });
      else setStep({ name: r.state === 'none' ? 'no_bill' : 'checking' });
    });
  /** Пока ждём банк, экран не сбрасываем: уйти можно только через отмену. */
  const paying = step.name === 'pay' && busy;
  const begin = (g: typeof goal) => {
    setGoal(g);
    setStep({ name: 'phone' });
  };

  return (
    <div className={s.kiosk}>
      <header className={s.head}>
        <img className={s.logo} src={logo} alt="Доступная стоматология" />
        <div className={s.when}>
          <time>{hhmm(now)}</time>
          <span>{formatDayMonth(now)}</span>
        </div>
      </header>
      <main className={s.body} key={step.name}>
        {step.name === 'welcome' && (
          <div className={`${s.step} ${s.center}`}>
            <h1 className={s.hello}>Здравствуйте!</h1>
            <p className={s.lead}>Пришли на приём? Отметьтесь здесь, и врач узнает, что вы в клинике.</p>
            <button type="button" className={s.start} onClick={() => begin('arrive')}>
              Отметить приход
            </button>
            <div className={s.pair}>
              <button type="button" className={s.second} onClick={() => begin('pay')}>
                Оплатить приём
              </button>
              <button type="button" className={s.second} onClick={() => begin('book')}>
                Записаться к врачу
              </button>
            </div>
            <p className={s.hint}>Понадобятся номер телефона и дата рождения.</p>
          </div>
        )}
        {step.name === 'phone' && (
          <InputScreen
            title="Ваш номер телефона"
            hint={goal === 'book' ? 'Мобильный, на него позвонит клиника. Для ребёнка это номер родителя' : 'Который вы указали при записи. Для ребёнка это номер родителя'}
            pad="digits"
            mask={maskPhone}
            placeholder="+7 ___ ___-__-__"
            initial={phone}
            check={(v) => phoneError(v) ?? (goal === 'book' && !phoneDigits(v).startsWith('9') ? 'Укажите мобильный номер' : undefined)}
            onBack={reset}
            onNext={(v) => {
              setPhone(v);
              setStep({ name: 'birth' });
            }}
          />
        )}
        {step.name === 'birth' && (
          <InputScreen
            title="Дата рождения пациента"
            hint="Того, кто идёт к врачу"
            pad="digits"
            mask={maskDate}
            placeholder="ДД.ММ.ГГГГ"
            busy={busy}
            check={(v) => {
              const r = checkBirthDate(v, today);
              return 'error' in r ? r.error : undefined;
            }}
            onBack={() => setStep({ name: 'phone' })}
            onNext={(v) => {
              const r = checkBirthDate(v, today);
              if (!('iso' in r)) return;
              setBirth(r.iso);
              if (goal === 'book') startBooking(r.iso);
              else if (goal === 'pay') startPay(r.iso);
              else identify(r.iso);
            }}
          />
        )}
        {step.name === 'pick' && (
          <div className={s.step}>
            <div className={s.ask}>
              <h1>На какое время вы записаны?</h1>
            </div>
            <div className={s.choices}>
              {step.visits.map((v) => (
                <button key={v.id} type="button" className={s.choice} disabled={busy} onClick={() => void run((stillHere) => checkIn(v.id, stillHere))}>
                  {hhmm(v.start)}
                </button>
              ))}
            </div>
          </div>
        )}
        {step.name === 'not_found' && (
          <Message title="Не нашли запись на сегодня" text="Проверьте номер телефона и дату рождения. Если записи у вас нет, запишитесь прямо здесь.">
            <button type="button" className={s.main} onClick={() => setStep({ name: 'phone' })}>
              Проверить данные
            </button>
            <button
              type="button"
              className={s.second}
              disabled={busy}
              onClick={() => {
                setGoal('book');
                // Телефон для отметки мог быть городским, а записываем только на мобильный.
                if (phoneDigits(phone).startsWith('9')) startBooking(birth);
                else setStep({ name: 'phone' });
              }}
            >
              Записаться к врачу
            </button>
            <button type="button" className={s.link} onClick={reset}>
              Закончить
            </button>
          </Message>
        )}
        {step.name === 'pay' && (
          <PaySteps
            bill={step.bill}
            phone={phone}
            clinicPhone={clinicPhone}
            busy={busy}
            run={(work) => void run(work)}
            onLeave={reset}
            onBook={() => {
              setGoal('book');
              if (phoneDigits(phone).startsWith('9')) startBooking(birth);
              else setStep({ name: 'phone' });
            }}
          />
        )}
        {step.name === 'checking' && <Checking clinicPhone={clinicPhone} onEnd={reset} />}
        {step.name === 'no_bill' && (
          <Message title="Счёта к оплате нет" text="Если вы только что вышли от врача, подождите пару минут: счёт появится, когда врач закроет приём. Если ждёте дольше, проверьте номер телефона и дату рождения.">
            <button type="button" className={s.main} disabled={busy} onClick={() => startPay(birth)}>
              Проверить ещё раз
            </button>
            <button type="button" className={s.second} onClick={() => setStep({ name: 'phone' })}>
              Исправить данные
            </button>
            <button type="button" className={s.link} onClick={reset}>
              Закончить
            </button>
          </Message>
        )}
        {step.name === 'book' && <BookSteps booker={step.booker} clinicPhone={clinicPhone} today={today} busy={busy} error={error} run={run} onLeave={reset} onDone={(start) => setStep({ name: 'booked', start })} />}
        {step.name === 'booked' && <Booked
            start={step.start}
            clinicPhone={clinicPhone}
            onEnd={reset}
            onArrive={
              clinicParts(step.start).date === today
                ? () => {
                    setGoal('arrive');
                    identify(birth);
                  }
                : undefined
            }
          />}
        {step.name === 'consent' && needs && (
          <Message mark="ok" title={`Вы отмечены, запись на ${hhmm(needs.start)}`} text="До приёма нужно оформить документы. Заполните данные здесь, тогда останется только подписать.">
            <p className={s.hint}>
              Нажимая «Согласен», вы разрешаете клинике обрабатывать введённые данные, в том числе сведения о здоровье, для оформления документов и лечения. Письменное согласие вы подпишете перед приёмом.
            </p>
            <button type="button" className={s.main} onClick={() => setStep(needs.data.length > 0 ? { name: 'data' } : { name: 'health_offer' })}>
              Согласен, заполнить
            </button>
            <button type="button" className={s.second} disabled={busy} onClick={toDone}>
              Заполню позже
            </button>
          </Message>
        )}
        {step.name === 'data' && needs && (
          <DataSteps
            missing={needs.data}
            minor={needs.minor}
            busy={busy}
            error={error}
            onLeave={toDone}
            onDone={(d) =>
              void run(async (stillHere) => {
                await kioskApi.submitData(d, Boolean(needs?.consent));
                if (!stillHere()) return;
                if (d.sex) setSex(d.sex as typeof sex);
                if (needs.health) setStep({ name: 'health_offer' });
                else await finish(stillHere);
              })
            }
          />
        )}
        {step.name === 'health_offer' && (
          <Message mark="ok" title={needs?.data.length ? 'Данные отправлены' : 'Вы отмечены'} text="Врачу нужна анкета здоровья: аллергии, болезни, лекарства. Ответы увидит только врач и его ассистент.">
            <button type="button" className={s.main} onClick={() => setStep({ name: 'health' })}>
              Заполнить сейчас, 2 минуты
            </button>
            <button type="button" className={s.second} disabled={busy} onClick={toDone}>
              Заполню с врачом
            </button>
          </Message>
        )}
        {step.name === 'health' && (
          <HealthSteps
            sex={sex}
            busy={busy}
            error={error}
            onLeave={toDone}
            onDone={(a) =>
              void run(async (stillHere) => {
                await kioskApi.submitHealth(a, Boolean(needs?.consent));
                if (stillHere()) await finish(stillHere);
              })
            }
          />
        )}
        {step.name === 'done' && <Done start={step.start} papers={step.papers} already={Boolean(needs?.already)} onEnd={reset} />}
        {step.name === 'stop' && (
          <Message title={step.title} text={step.text}>
            <p className={s.lead}>Если не выходит, позвоните в клинику: {clinicPhone}</p>
            <button type="button" className={s.second} onClick={reset}>
              К началу
            </button>
          </Message>
        )}
      </main>
      <footer className={s.foot}>
        <span>Нужна помощь? Позвоните: {clinicPhone}</span>
        {!['welcome', 'done', 'booked', 'stop', 'not_found', 'no_bill', 'checking'].includes(step.name) && !paying && (
          <button type="button" className={s.quit} onClick={reset}>
            Закончить
          </button>
        )}
      </footer>
      {!['welcome', 'done', 'booked'].includes(step.name) && !paying && <IdleGuard onTimeout={reset} />}
    </div>
  );
}

function Booked({ start, clinicPhone, onEnd, onArrive }: { start: string; clinicPhone: string; onEnd: () => void; /** Приём сегодня: пациент может остаться ждать. */ onArrive?: () => void }) {
  const left = useCountdown(BOOKED_SEC, onEnd);
  return (
    <div className={`${s.step} ${s.center}`} role="status">
      <span className={s.mark} aria-hidden>
        ✓
      </span>
      <h1>Вы записаны</h1>
      <div className={s.ticket}>
        <span>{formatDay(clinicParts(start).date)}</span>
        <time>{hhmm(start)}</time>
      </div>
      <p className={s.lead}>{onArrive ? 'Останетесь ждать, отметим приход сейчас. Уйдёте, отметьтесь здесь, когда вернётесь.' : 'Сфотографируйте экран, чтобы не забыть время. Возьмите с собой паспорт. Когда придёте, отметьтесь здесь же.'}</p>
      {!onArrive && <p className={s.hint}>Перенести или отменить запись можно по телефону {clinicPhone}</p>}
      <div className={s.pair}>
        {onArrive && (
          <button type="button" className={s.main} onClick={onArrive}>
            Останусь ждать
          </button>
        )}
        <button type="button" className={onArrive ? s.second : s.main} onClick={onEnd}>
          Хорошо ({left})
        </button>
      </div>
    </div>
  );
}

function Done({ start, papers, already, onEnd }: { start: string; papers: boolean; already: boolean; onEnd: () => void }) {
  const left = useCountdown(DONE_SEC, onEnd);
  return (
    <div className={`${s.step} ${s.center}`} role="status">
      <span className={s.mark} aria-hidden>
        ✓
      </span>
      <h1>{already ? 'Вы уже отмечены' : 'Готово, вы отмечены'}</h1>
      <div className={s.ticket}>
        <span>Ваше время</span>
        <time>{hhmm(start)}</time>
      </div>
      {papers ? (
        <p className={s.papers}>
          <b>Присаживайтесь и приготовьте паспорт</b>
          <span>Перед приёмом сотрудник клиники сверит данные и даст документы на подпись.</span>
        </p>
      ) : (
        <p className={s.lead}>Присаживайтесь. Когда на табло появится ваше время, проходите в кабинет.</p>
      )}
      <button type="button" className={s.main} onClick={onEnd}>
        Хорошо ({left})
      </button>
    </div>
  );
}

/** Пациент отошёл, не закончив: его данные не должны достаться следующему. */
function IdleGuard({ onTimeout }: { onTimeout: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (asking) return;
    let t: ReturnType<typeof setTimeout>;
    const wait = () => {
      clearTimeout(t);
      t = setTimeout(() => setAsking(true), (IDLE_SEC - IDLE_WARN_SEC) * 1000);
    };
    wait();
    window.addEventListener('pointerdown', wait);
    window.addEventListener('keydown', wait);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', wait);
      window.removeEventListener('keydown', wait);
    };
  }, [asking]);
  return asking ? <StillHere onStay={() => setAsking(false)} onTimeout={onTimeout} /> : null;
}

function StillHere({ onStay, onTimeout }: { onStay: () => void; onTimeout: () => void }) {
  const left = useCountdown(IDLE_WARN_SEC, onTimeout);
  return (
    <div className={s.overlay} role="alertdialog" aria-labelledby="still-here">
      <div>
        <h1 id="still-here">Вы ещё здесь?</h1>
        <p className={s.lead}>Через {left} сек. экран очистится, чтобы ваши данные никто не увидел.</p>
        <button type="button" className={s.main} autoFocus onClick={onStay}>
          Продолжить
        </button>
      </div>
    </div>
  );
}
