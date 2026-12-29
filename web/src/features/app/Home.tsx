import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { VisitPrep } from '../../domain/app';
import { type CabinetInfo, type CabinetPerson, type CabinetVisit, MAX_UPCOMING } from '../../domain/cabinet';
import { telHref } from '../../domain/masks';
import { Badge, Button, Callout, Card, Loading } from '../../ui';
import { OfferList } from '../cabinet/BookVisit';
import { VISIT_STATE, VisitCard } from '../cabinet/CabinetHome';
import { doctorOf, Problem, whenText } from '../cabinet/shared';
import { upcomingOf } from './Book';
import { APP_SCOPE, useApp } from './client';
import { missingOf, useProfile } from './MyData';
import type { PrepPart } from './Prep';
import s from './app.module.css';

/** Варианты главного экрана на выбор: меню разделов, ближайший визит, сразу список услуг. */
export type HomeView = 'menu' | 'visit' | 'services';

interface HomeProps {
  info: CabinetInfo;
  person: CabinetPerson;
  done?: string;
  onBook: (offerId?: string) => void;
  onMove: (v: CabinetVisit) => void;
  onPrep: (part: PrepPart, prep: VisitPrep) => void;
  onVisits: () => void;
  onData: () => void;
  onFamily: () => void;
  onClinic: () => void;
}
interface ViewProps extends HomeProps {
  upcoming: CabinetVisit[];
  prep?: VisitPrep | null;
}

export function Home({ view, ...props }: HomeProps & { view: HomeView }) {
  const { info, person, done } = props;
  const { api } = useApp();
  const visits = useQuery({ queryKey: [APP_SCOPE, 'visits', person.id], queryFn: () => api.visits(person.id), refetchInterval: 30_000 });
  const prep = useQuery({ queryKey: [APP_SCOPE, 'prep', person.id], queryFn: () => api.prep(person.id) });
  if (!visits.data) return visits.error ? <Problem error={visits.error} onRetry={() => void visits.refetch()} /> : <Loading what="Загружаем записи" />;
  const all = { ...props, upcoming: upcomingOf(visits.data, info), prep: prep.data };
  return (
    <>
      {done && (
        <Callout tone="ok" role="status">
          <b>{done}</b>
        </Callout>
      )}
      {view === 'menu' && <MenuView {...all} />}
      {view === 'visit' && <VisitView {...all} />}
      {view === 'services' && <ServicesView {...all} />}
      {prep.error && !prep.data && <Problem error={prep.error} onRetry={() => void prep.refetch()} />}
    </>
  );
}

const BookButton = ({ onBook }: { onBook: () => void }) => (
  <button type="button" className={s.bookBig} onClick={onBook}>
    Записаться на приём
  </button>
);

/** Ближайший визит одной строкой. Подтвердить, перенести и отменить можно в «Визитах». */
function VisitStrip({ info, upcoming, onVisits }: ViewProps) {
  const next = upcoming[0];
  if (!next) return null;
  return (
    <button type="button" className={`${s.row} ${s.strip}`} onClick={onVisits}>
      <small>Ближайший визит</small>
      <b>{whenText(next.start)}</b>
      <small>{doctorOf(info, next.doctorId)?.fullName}</small>
      {next.canConfirm ? <Badge tone="warn">Нажмите, чтобы подтвердить</Badge> : <Badge tone={VISIT_STATE[next.state].tone}>{VISIT_STATE[next.state].label}</Badge>}
    </button>
  );
}

function MenuView(props: ViewProps) {
  const { info, person, upcoming, prep, onBook, onVisits, onData, onPrep, onFamily, onClinic } = props;
  const profile = useProfile(person).data;
  const missing = profile && missingOf(profile).length > 0;
  const health = profile?.health.status;
  return (
    <>
      <h1>Здравствуйте!</h1>
      <VisitStrip {...props} />
      <BookButton onBook={() => onBook()} />
      <div className={s.tiles}>
        <Tile icon="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4" title="Мои визиты" note={upcoming.length > 0 ? `Предстоящих: ${upcoming.length}` : 'Предстоящих нет'} onClick={onVisits} />
        <Tile icon="M4 5h16v14H4zM9 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 16c0-2 6-2 6 0M15 10h3M15 14h3" title={person.child ? 'Данные ребёнка' : 'Мои данные'} note={missing ? 'Заполните' : profile?.pending.length ? 'На проверке' : profile ? 'Заполнены' : undefined} todo={missing} onClick={onData} />
        <Tile
          icon="M12 20S4 15 4 9a4 4 0 0 1 8-1.5A4 4 0 0 1 20 9c0 6-8 11-8 11z"
          title="Анкета здоровья"
          note={health === 'ok' ? 'Заполнена' : health && (prep ? 'Заполните' : 'Понадобится к визиту')}
          todo={Boolean(prep?.health)}
          onClick={() => (prep?.health ? onPrep('health', prep) : onData())}
        />
        <Tile icon="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-3.5 3-5 6.5-5s6.5 1.5 6.5 5M17 12a2.5 2.5 0 1 0 0-5M18 15c2 .5 3.5 2 3.5 4" title="Семья" note="Записать ребёнка или близкого" onClick={onFamily} />
        <Tile icon="M12 21s7-6.5 7-12a7 7 0 1 0-14 0c0 5.5 7 12 7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z" title="Клиника" note="Адрес и часы работы" onClick={onClinic} />
        <Tile icon="M6 3h4l1.5 5-2.5 1.5a12 12 0 0 0 5.5 5.5L16 12.5l5 1.5v4a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z" title="Позвонить" note={info.clinicPhone} href={telHref(info.clinicPhone)} />
      </div>
    </>
  );
}

function Tile({ icon, title, note, todo, onClick, href }: { icon: string; title: string; note?: ReactNode; todo?: boolean; onClick?: () => void; href?: string }) {
  const body = (
    <>
      <svg viewBox="0 0 24 24" aria-hidden>
        <path d={icon} />
      </svg>
      <b>{title}</b>
      {note && <small className={todo ? s.need : undefined}>{note}</small>}
    </>
  );
  return href ? (
    <a className={s.tile} href={href}>
      {body}
    </a>
  ) : (
    <button type="button" className={s.tile} onClick={onClick}>
      {body}
    </button>
  );
}

function VisitView({ info, person, upcoming, prep, onBook, onMove, onPrep, onVisits }: ViewProps) {
  const next = upcoming[0];
  return (
    <>
      <BookButton onBook={() => onBook()} />
      {next ? (
        <>
          <h1>Ближайший визит</h1>
          <VisitCard info={info} visit={next} onMove={() => onMove(next)} />
          {prep && <PrepCard prep={prep} person={person} onOpen={(part) => onPrep(part, prep)} />}
          {upcoming.length > 1 && (
            <button type="button" className={s.row} onClick={onVisits}>
              <b>Ещё один визит</b>
              <small>{whenText(upcoming[1].start)}</small>
            </button>
          )}
        </>
      ) : (
        <Card>
          <h1>Записей нет</h1>
          <p>Выберите, что нужно, и удобное время. Запись сразу попадёт в расписание клиники.</p>
        </Card>
      )}
    </>
  );
}

function ServicesView(props: ViewProps) {
  const { info, upcoming, prep, onBook, onData, onPrep } = props;
  return (
    <>
      <VisitStrip {...props} />
      {prep && (prep.data.length > 0 || prep.health) && (
        <button type="button" className={s.row} onClick={() => (prep.data.length > 0 ? onData() : onPrep('health', prep))}>
          <b className={s.need}>{prep.data.length > 0 ? 'Заполните данные для договора' : 'Заполните анкету здоровья'}</b>
          <small>Оформление в клинике займёт меньше времени</small>
        </button>
      )}
      <h1>На что записаться?</h1>
      {upcoming.length >= MAX_UPCOMING ? <BookButton onBook={() => onBook()} /> : <OfferList info={info} onPick={onBook} />}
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
