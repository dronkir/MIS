import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type CabinetInfo, type CabinetPerson, type CabinetVisit, MAX_UPCOMING } from '../../domain/cabinet';
import { telHref } from '../../domain/masks';
import { Card, Loading } from '../../ui';
import { BookVisit } from '../cabinet/BookVisit';
import { OPEN_STATES, VisitCard } from '../cabinet/CabinetHome';
import { BackButton, Problem } from '../cabinet/shared';
import { APP_SCOPE, useApp } from './client';
import s from './app.module.css';

export const upcomingOf = (visits: CabinetVisit[], info: CabinetInfo) => visits.filter((v) => OPEN_STATES.includes(v.state) && Date.parse(v.end) > Date.parse(info.now));

/** Кнопка «Записаться» есть на всех вкладках. Кого записываем и можно ли, выясняем до формы, а не после. */
export function Book({ info, people, person: known, startWith, onBack, onMove, onDone }: {
  info: CabinetInfo;
  people: CabinetPerson[];
  /** Не задан: на экране не было видно, чьи записи открыты. */
  person?: CabinetPerson;
  startWith?: string;
  onBack: () => void;
  onMove: (v: CabinetVisit) => void;
  onDone: (person: CabinetPerson, text: string) => Promise<void>;
}) {
  const { api } = useApp();
  const [person, setPerson] = useState(known ?? (people.length === 1 ? people[0] : undefined));
  const visits = useQuery({ queryKey: [APP_SCOPE, 'visits', person?.id], queryFn: () => api.visits(person!.id), enabled: Boolean(person) });
  if (!person) {
    return (
      <>
        <BackButton onClick={onBack}>Назад</BackButton>
        <h1>Кого записать?</h1>
        <div className={s.stack}>
          {people.map((p) => (
            <button key={p.id} type="button" className={s.choice} onClick={() => setPerson(p)}>
              {p.name} {p.child && '(ребёнок)'}
            </button>
          ))}
        </div>
      </>
    );
  }
  if (!visits.data) {
    return (
      <>
        <BackButton onClick={onBack}>Назад</BackButton>
        {visits.error ? <Problem error={visits.error} onRetry={() => void visits.refetch()} /> : <Loading what="Проверяем записи" />}
      </>
    );
  }
  const upcoming = upcomingOf(visits.data, info);
  if (upcoming.length >= MAX_UPCOMING) {
    return (
      <>
        <BackButton onClick={onBack}>Назад</BackButton>
        <h1>У вас уже {MAX_UPCOMING} записи</h1>
        <Card>
          <p>Больше в приложении не записываем. Перенесите одну из записей или позвоните, администратор запишет вас ещё раз.</p>
          <a className={s.link} href={telHref(info.clinicPhone)}>
            Позвонить {info.clinicPhone}
          </a>
        </Card>
        {upcoming.map((v) => (
          <VisitCard key={v.id} info={info} visit={v} onMove={() => onMove(v)} />
        ))}
      </>
    );
  }
  return <BookVisit info={info} person={person} startWith={startWith} onBack={onBack} onDone={(text) => onDone(person, text)} />;
}
