import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { cabinetApi } from '../../data/cabinet';
import type { CabinetInfo, CabinetPerson, CabinetVisit } from '../../domain/cabinet';
import { clinicParts } from '../../domain/time';
import { Button, LinkButton, Loading } from '../../ui';
import logo from '../../ui/clinic-logo.jpg';
import { BookVisit } from './BookVisit';
import { CabinetHome } from './CabinetHome';
import { MoveVisit } from './MoveVisit';
import { PersonForm, SignIn } from './SignIn';
import { Problem } from './shared';
import s from './cabinet.module.css';

type View = { name: 'home'; done?: string } | { name: 'book' } | { name: 'move'; visit: CabinetVisit } | { name: 'person' };

/** Личный кабинет пациента. Встраивается в страницу сайта клиники, поэтому ничего не знает о сотрудниках и их правах. */
export function CabinetPage() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['cabinet', 'info'], queryFn: cabinetApi.info });
  const session = useQuery({ queryKey: ['cabinet', 'session'], queryFn: cabinetApi.session });
  const [personId, setPersonId] = useState('');
  const [view, setView] = useState<View>({ name: 'home' });
  // В демо расписание персонала живёт в той же вкладке и должно увидеть запись сразу.
  const refresh = () => qc.invalidateQueries();
  const top = useRef<HTMLElement>(null);
  const shown = `${session.data?.stage} ${view.name}`;
  const first = useRef(shown);
  useEffect(() => {
    if (first.current === shown) return;
    first.current = shown;
    top.current?.scrollIntoView?.({ block: 'start' });
    top.current?.focus({ preventScroll: true });
  }, [shown]);

  const people = session.data?.stage === 'ready' ? session.data.people : [];
  const person = people.find((p) => p.id === personId) ?? people[0];
  const error = info.error ?? session.error;

  const signOut = async () => {
    await cabinetApi.signOut();
    setPersonId('');
    setView({ name: 'home' });
    await refresh();
  };

  return (
    <div className={s.site}>
      <DemoBar person={person} />
      <header className={s.head}>
        <img className={s.logo} src={logo} alt="Доступная стоматология" width={763} height={250} />
        {info.data && <span className={s.phone}>{info.data.clinicPhone}</span>}
      </header>
      <main ref={top} className={s.main} tabIndex={-1}>
        {!info.data || !session.data ? (
          error ? <Problem error={error} onRetry={() => void refresh()} /> : <Loading what="Открываем кабинет" />
        ) : session.data.stage !== 'ready' || !person ? (
          <SignIn info={info.data} session={session.data} onDone={refresh} onSignOut={signOut} />
        ) : (
          <>
            {view.name === 'home' && <People people={people} current={person.id} onPick={setPersonId} onAdd={() => setView({ name: 'person' })} onSignOut={signOut} />}
            <Content
              info={info.data}
              person={person}
              view={view}
              onView={setView}
              onDone={async (done) => {
                await refresh();
                setView({ name: 'home', done });
              }}
              onPerson={async (p) => {
                await refresh();
                setPersonId(p.id);
                setView({ name: 'home' });
              }}
            />
          </>
        )}
      </main>
      {info.data && (
        <footer className={s.foot}>
          {info.data.clinicAddress} · приём с 9 до 22, перерыв с 15 до 16
        </footer>
      )}
    </div>
  );
}

function Content({ info, person, view, onView, onDone, onPerson }: {
  info: CabinetInfo;
  person: CabinetPerson;
  view: View;
  onView: (v: View) => void;
  onDone: (text: string) => Promise<void>;
  onPerson: (p: CabinetPerson) => Promise<void>;
}) {
  const home = () => onView({ name: 'home' });
  switch (view.name) {
    case 'book':
      return <BookVisit info={info} person={person} onBack={home} onDone={onDone} />;
    case 'move':
      return <MoveVisit info={info} visit={view.visit} onBack={home} onDone={onDone} />;
    case 'person':
      return <PersonForm today={clinicParts(info.now).date} title="Записать другого человека" onDone={onPerson} onBack={home} />;
    case 'home':
      return <CabinetHome key={person.id} info={info} person={person} done={view.done} onBook={() => onView({ name: 'book' })} onMove={(visit) => onView({ name: 'move', visit })} />;
  }
}

function People({ people, current, onPick, onAdd, onSignOut }: { people: CabinetPerson[]; current: string; onPick: (id: string) => void; onAdd: () => void; onSignOut: () => void }) {
  return (
    <div className={s.people}>
      <div className={s.peopleList} role="group" aria-label="Чьи записи показать">
        {people.map((p) => (
          <button key={p.id} type="button" className={p.id === current ? `${s.person} ${s.on}` : s.person} aria-pressed={p.id === current} onClick={() => onPick(p.id)}>
            {p.name}
            {p.child && <small>ребёнок</small>}
          </button>
        ))}
        <Button variant="ghost" size="lg" onClick={onAdd}>
          + Записать ребёнка или близкого
        </Button>
      </div>
      <Button variant="ghost" size="lg" onClick={onSignOut}>
        Выйти
      </Button>
    </div>
  );
}

/** Полоса демо-стенда. На сайте клиники её нет. */
function DemoBar({ person }: { person?: CabinetPerson }) {
  const visits = useQuery({ queryKey: ['cabinet', 'visits', person?.id], queryFn: () => cabinetApi.visits(person!.id), enabled: Boolean(person) });
  const next = visits.data?.filter((v) => ['booked', 'confirmed', 'cancel_requested'].includes(v.state)).at(-1);
  return (
    <div className={s.demo}>
      <span>
        <b>Демо.</b> Так кабинет выглядит на сайте клиники. Телефоны для входа: +7 900 000-00-01 (дата рождения 14.05.1992) или любой новый.
      </span>
      {next && <LinkButton to={`/schedule?date=${clinicParts(next.start).date}&visit=${next.id}`}>Эта запись в расписании</LinkButton>}
      <LinkButton to="/schedule">К расписанию</LinkButton>
    </div>
  );
}
