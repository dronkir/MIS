import { useQuery } from '@tanstack/react-query';
import type { VisitPrep } from '../../domain/app';
import { type CabinetInfo, type CabinetPerson, type CabinetVisit, MAX_UPCOMING } from '../../domain/cabinet';
import { Badge, Button, Callout, Card, Loading } from '../../ui';
import { OPEN_STATES, VisitCard } from '../cabinet/CabinetHome';
import { Problem, whenText } from '../cabinet/shared';
import { APP_SCOPE, useApp } from './client';
import type { PrepPart } from './Prep';
import s from './app.module.css';

export function Home({ info, person, done, onBook, onMove, onPrep, onVisits }: {
  info: CabinetInfo;
  person: CabinetPerson;
  done?: string;
  onBook: () => void;
  onMove: (v: CabinetVisit) => void;
  onPrep: (part: PrepPart, prep: VisitPrep) => void;
  onVisits: () => void;
}) {
  const { api } = useApp();
  const visits = useQuery({ queryKey: [APP_SCOPE, 'visits', person.id], queryFn: () => api.visits(person.id), refetchInterval: 30_000 });
  const prep = useQuery({ queryKey: [APP_SCOPE, 'prep', person.id], queryFn: () => api.prep(person.id) });
  if (!visits.data) return visits.error ? <Problem error={visits.error} onRetry={() => void visits.refetch()} /> : <Loading what="Загружаем записи" />;
  const upcoming = visits.data.filter((v) => OPEN_STATES.includes(v.state) && Date.parse(v.end) > Date.parse(info.now));
  const next = upcoming[0];

  return (
    <>
      {done && (
        <Callout tone="ok" role="status">
          <b>{done}</b>
        </Callout>
      )}
      {next ? (
        <>
          <h1>Ближайший визит</h1>
          <VisitCard info={info} visit={next} onMove={() => onMove(next)} />
          {prep.data ? <PrepCard prep={prep.data} person={person} onOpen={(part) => onPrep(part, prep.data!)} /> : prep.error && <Problem error={prep.error} onRetry={() => void prep.refetch()} />}
          {upcoming.length > 1 && (
            <button type="button" className={s.row} onClick={onVisits}>
              <span>
                <b>Ещё один визит</b>
                <small>{whenText(upcoming[1].start)}</small>
              </span>
            </button>
          )}
        </>
      ) : (
        <Card>
          <h1>Записей нет</h1>
          <p>Выберите, что нужно, и удобное время. Запись сразу попадёт в расписание клиники.</p>
        </Card>
      )}
      {upcoming.length < MAX_UPCOMING && (
        <Button variant={next ? undefined : 'primary'} size="lg" block onClick={onBook}>
          {next ? 'Записаться ещё раз' : 'Записаться на приём'}
        </Button>
      )}
    </>
  );
}

function PrepCard({ prep, person, onOpen }: { prep: VisitPrep; person: CabinetPerson; onOpen: (part: PrepPart) => void }) {
  const needData = prep.data.length > 0;
  const ready = !needData && !prep.health && prep.signed && !prep.sent;
  return (
    <Card aria-label="Подготовка к визиту">
      <h2>{ready ? 'К визиту всё готово' : 'Подготовьтесь к визиту'}</h2>
      {!ready && (needData || prep.health) && <p className={s.muted}>Заполните заранее, и в клинике оформление займёт меньше времени.</p>}
      <ul className={s.prep}>
        {needData ? (
          <Todo label="Данные для договора" hint="Понадобится паспорт" onOpen={() => onOpen('data')} />
        ) : (
          <Ready label="Данные для договора" hint={prep.sent ? 'Отправлены, администратор сверит их с паспортом' : undefined} />
        )}
        {prep.health ? (
          <Todo label="Анкета здоровья" hint="Около 2 минут. Ответы увидят только врач и ассистент" onOpen={() => onOpen('health')} />
        ) : (
          <Ready label="Анкета здоровья" hint="Если здоровье изменилось, скажите врачу" />
        )}
        {prep.signed ? (
          <Ready label="Договор и согласия подписаны" />
        ) : (
          <li>
            <span>
              Договор и согласия
              <small>
                Подпишете в клинике. Придите на 15 минут раньше и возьмите паспорт{person.child && '. С ребёнком нужен родитель или законный представитель'}
              </small>
            </span>
          </li>
        )}
      </ul>
    </Card>
  );
}

function Todo({ label, hint, onOpen }: { label: string; hint: string; onOpen: () => void }) {
  return (
    <li>
      <span>
        {label}
        <small>{hint}</small>
      </span>
      <Button variant="primary" size="lg" aria-label={`Заполнить: ${label.toLowerCase()}`} onClick={onOpen}>
        Заполнить
      </Button>
    </li>
  );
}

function Ready({ label, hint }: { label: string; hint?: string }) {
  return (
    <li>
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <Badge tone="ok">Готово</Badge>
    </li>
  );
}
