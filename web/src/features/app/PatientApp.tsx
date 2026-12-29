import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { type AppApi, type AppDevice, LOCK_AFTER_MIN, type VisitPrep } from '../../domain/app';
import type { CabinetVisit } from '../../domain/cabinet';
import { clinicParts } from '../../domain/time';
import { Button, Loading } from '../../ui';
import logo from '../../ui/clinic-logo.jpg';
import { CabinetHome } from '../cabinet/CabinetHome';
import { CabinetClientContext } from '../cabinet/client';
import { MoveVisit } from '../cabinet/MoveVisit';
import { PersonForm, SignIn } from '../cabinet/SignIn';
import { Problem } from '../cabinet/shared';
import site from '../cabinet/cabinet.module.css';
import { Book } from './Book';
import { APP_SCOPE, AppContext, useApp } from './client';
import { Clinic } from './Clinic';
import { Home, type HomeView } from './Home';
import { MyData } from './MyData';
import { PinLock, PinSetup } from './Pin';
import { Prep, type PrepPart } from './Prep';
import { Profile } from './Profile';
import s from './app.module.css';

type Tab = 'home' | 'visits' | 'clinic' | 'profile';
/** Экраны поверх вкладок: пока они открыты, нижнего меню нет. */
type Over = { name: 'book'; offerId?: string } | { name: 'data' } | { name: 'move'; visit: CabinetVisit } | { name: 'person' } | { name: 'prep'; part: PrepPart; prep: VisitPrep };

const PLUS = 'M12 5v14M5 12h14';
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'home', label: 'Главная', icon: 'M3 11 12 4l9 7M5 10v10h14V10' },
  { id: 'visits', label: 'Визиты', icon: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4' },
  { id: 'clinic', label: 'Клиника', icon: 'M12 21s7-6.5 7-12a7 7 0 1 0-14 0c0 5.5 7 12 7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z' },
  { id: 'profile', label: 'Профиль', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.5-6 8-6s8 2 8 6' },
];

/** Приложение пациента. О сотрудниках, адресной строке и самом телефоне не знает: сервер и телефон ему передают. */
export function PatientApp({ api, device, home = 'visit' }: { api: AppApi; device: AppDevice; home?: HomeView }) {
  const [ctx] = useState(() => ({ api, device }));
  const [cabinet] = useState(() => ({ api, scope: APP_SCOPE }));
  return (
    <AppContext value={ctx}>
      <CabinetClientContext value={cabinet}>
        <div className={`${site.site} ${s.app}`}>
          <Gate api={api} device={device} home={home} />
        </div>
      </CabinetClientContext>
    </AppContext>
  );
}

/** Кто открыл приложение: вход по SMS, затем код на телефоне. */
function Gate({ api, device, home }: { api: AppApi; device: AppDevice; home: HomeView }) {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: [APP_SCOPE, 'info'], queryFn: () => api.info() });
  const session = useQuery({ queryKey: [APP_SCOPE, 'session'], queryFn: () => api.session() });
  const [hasPin, setHasPin] = useState<boolean>();
  const [locked, setLocked] = useState(true);
  const stage = session.data?.stage;
  const refresh = () => qc.invalidateQueries();

  useEffect(() => void device.hasPin().then(setHasPin), [device]);
  // Сеанса нет — код от прошлого владельца телефона больше ничего не открывает.
  useEffect(() => {
    if (stage === 'guest') void device.setPin(null).then(() => setHasPin(false));
  }, [stage, device]);
  useEffect(() => {
    let left = 0;
    const onChange = () => {
      if (document.hidden) left = Date.now();
      else if (left && Date.now() - left >= LOCK_AFTER_MIN * 60_000) setLocked(true);
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  /** Сеанс закрыт: стираем код и всё, что успели загрузить. */
  const leave = async () => {
    await device.setPin(null);
    setHasPin(false);
    setLocked(true);
    qc.removeQueries({ predicate: (q) => q.queryKey[0] === APP_SCOPE && !['info', 'session'].includes(String(q.queryKey[1])) });
    await refresh();
  };
  const signOut = async () => {
    await api.signOut();
    await leave();
  };

  const error = info.error ?? session.error;
  if (!info.data || !session.data || hasPin === undefined) {
    return <Entry>{error ? <Problem error={error} onRetry={() => void refresh()} /> : <Loading what="Открываем приложение" />}</Entry>;
  }
  if (session.data.stage !== 'ready') {
    return (
      <Entry>
        <SignIn info={info.data} session={session.data} onDone={refresh} onSignOut={signOut} />
      </Entry>
    );
  }
  const open = () => {
    setHasPin(true);
    setLocked(false);
  };
  if (!hasPin) {
    return (
      <Entry>
        <PinSetup onDone={open} />
      </Entry>
    );
  }
  return (
    <>
      {locked && (
        <Entry>
          <PinLock onUnlock={open} onForgot={signOut} />
        </Entry>
      )}
      <Main home={home} locked={locked} info={info.data} session={session.data} offline={Boolean(error)} onSignOut={signOut} onDeleted={leave} />
    </>
  );
}

function Entry({ children }: { children: ReactNode }) {
  return (
    <main className={`${s.scroll} ${s.entry}`}>
      <img className={site.logo} src={logo} alt="Доступная стоматология" width={763} height={250} />
      {children}
    </main>
  );
}

function Main({ home, locked, info, session, offline, onSignOut, onDeleted }: {
  home: HomeView;
  locked: boolean;
  info: Awaited<ReturnType<AppApi['info']>>;
  session: Extract<Awaited<ReturnType<AppApi['session']>>, { stage: 'ready' }>;
  offline: boolean;
  onSignOut: () => Promise<void>;
  onDeleted: () => Promise<void>;
}) {
  const qc = useQueryClient();
  const { api, device } = useApp();
  const [tab, setTab] = useState<Tab>('home');
  const [over, setOver] = useState<Over | null>(null);
  const [done, setDone] = useState<string>();
  const [personId, setPersonId] = useState('');
  // До первого верного кода ничего не загружаем. Потом экран прячем, а не убираем: начатая анкета не пропадёт.
  const [opened, setOpened] = useState(!locked);
  if (!locked && !opened) setOpened(true);
  const root = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const person = session.people.find((p) => p.id === personId) ?? session.people[0];
  // Загружают вкладки, здесь только следим, не устарели ли данные.
  const visits = useQuery({ queryKey: [APP_SCOPE, 'visits', person.id], queryFn: () => api.visits(person.id), enabled: false });

  const go = (next: Tab, text?: string) => {
    setOver(null);
    setTab(next);
    setDone(text);
  };
  const finish = async (text: string) => {
    await qc.invalidateQueries();
    go('home', text);
  };
  useEffect(() => {
    // В новых браузерах scrollTo возвращает Promise, а эффект не должен возвращать ничего, кроме отписки.
    scroll.current?.scrollTo?.({ top: 0 });
  }, [tab, over]);

  const back = () => {
    if (locked) return false;
    const dialog = root.current?.querySelector('dialog[open]');
    if (dialog) {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      return true;
    }
    // На экране уже есть кнопка «Назад», она знает свой предыдущий шаг.
    const button = root.current?.querySelector<HTMLButtonElement>('[data-back]');
    if (button) button.click();
    else if (tab !== 'home') go('home');
    else return false;
    return true;
  };
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => device.onBack(() => backRef.current()), [device]);
  useEffect(() => device.onReminderOpen(() => go('visits')), [device]);

  if (!opened) return null;
  const close = () => setOver(null);
  const book = (offerId?: string) => setOver({ name: 'book', offerId });
  const showData = (id: string) => {
    setPersonId(id);
    setOver({ name: 'data' });
  };
  const move = (visit: CabinetVisit) => setOver({ name: 'move', visit });
  const lost = offline || Boolean(visits.error && visits.data);
  return (
    <div ref={root} className={s.main} hidden={locked}>
      {lost && (
        <div className={s.lost} role="alert">
          <span>Нет связи. Записи могли измениться.</span>
          <Button onClick={() => void qc.invalidateQueries()}>Повторить</Button>
        </div>
      )}
      <main ref={scroll} className={s.scroll}>
        {over ? (
          <>
            {over.name === 'book' && (
              <Book
                info={info}
                people={session.people}
                person={tab === 'home' || tab === 'visits' ? person : undefined}
                startWith={over.offerId}
                onBack={close}
                onMove={move}
                onDone={(p, text) => {
                  setPersonId(p.id);
                  return finish(text);
                }}
              />
            )}
            {over.name === 'data' && <MyData info={info} person={person} onBack={close} onHealth={(prep) => setOver({ name: 'prep', part: 'health', prep })} />}
            {over.name === 'move' && <MoveVisit info={info} visit={over.visit} onBack={close} onDone={finish} />}
            {over.name === 'prep' && <Prep part={over.part} person={person} prep={over.prep} onBack={close} onDone={finish} />}
            {over.name === 'person' && (
              <PersonForm
                today={clinicParts(info.now).date}
                title="Записать другого человека"
                onBack={close}
                onDone={async (p) => {
                  await qc.invalidateQueries();
                  setPersonId(p.id);
                  go('home');
                }}
              />
            )}
          </>
        ) : (
          <>
            {session.people.length > 1 && (tab === 'home' || tab === 'visits') && (
              <div className={site.peopleList} role="group" aria-label="Чьи записи показать">
                {session.people.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={p.id === person.id ? `${site.person} ${site.on}` : site.person}
                    aria-pressed={p.id === person.id}
                    onClick={() => {
                      setPersonId(p.id);
                      setDone(undefined);
                    }}
                  >
                    {p.name}
                    {p.child && <small>ребёнок</small>}
                  </button>
                ))}
              </div>
            )}
            {tab === 'home' && (
              <Home
                key={person.id}
                view={home}
                info={info}
                person={person}
                done={done}
                onBook={book}
                onMove={move}
                onPrep={(part, prep) => setOver({ name: 'prep', part, prep })}
                onVisits={() => go('visits')}
                onData={() => showData(person.id)}
                onFamily={() => go('profile')}
                onClinic={() => go('clinic')}
              />
            )}
            {tab === 'visits' && <CabinetHome key={person.id} info={info} person={person} onBook={() => book()} onMove={move} />}
            {tab === 'clinic' && <Clinic info={info} />}
            {tab === 'profile' && <Profile phone={session.phone} people={session.people} onData={(p) => showData(p.id)} onAdd={() => setOver({ name: 'person' })} onSignOut={onSignOut} onDeleted={onDeleted} />}
          </>
        )}
      </main>
      {!over && (
        <nav className={s.tabs} aria-label="Разделы">
          {TABS.map((t, i) => (
            <Fragment key={t.id}>
              {i === 2 && (
                <button type="button" className={s.tabBook} onClick={() => book()}>
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <path d={PLUS} />
                  </svg>
                  Записаться
                </button>
              )}
              <button type="button" aria-current={t.id === tab ? 'page' : undefined} onClick={() => go(t.id)}>
                <svg viewBox="0 0 24 24" aria-hidden>
                  <path d={t.icon} />
                </svg>
                {t.label}
              </button>
            </Fragment>
          ))}
        </nav>
      )}
    </div>
  );
}
