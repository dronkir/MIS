import { useEffect, useRef, useState } from 'react';
import { useSession } from '../../app/session';
import { api, DATA_SOURCE } from '../../data/api';
import { fatal, useOnline } from '../../data/connection';
import { useBoard, useDay, useDirectory, useOperationalMutation } from '../../data/queries';
import { canInvite } from '../../domain/appointment';
import type { Board, BoardNow, BoardRoom, BoardVisit } from '../../domain/board';
import { clinicIso, clinicParts, formatDayMonth, hhmm } from '../../domain/time';
import { Button, ErrorState, LinkButton, Loading, useToast } from '../../ui';
import { chime, unlockSound } from './chime';
import s from './board.module.css';

const weekday = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', weekday: 'long' });

/** Табло для пациентов на экране в холле: на него только смотрят. Имён нет, приглашаем по времени записи. */
export function BoardPage() {
  const board = useBoard();
  const online = useOnline();
  const now = useClock();
  const { running, start, stop } = useFullScreen();
  useChime(board.data);

  if (board.isLoading) return <Loading what="Загружаю табло" />;
  if (fatal(board.error)) return <ErrorState error={board.error} />;

  return (
    <div className={s.screen}>
      {!running && <SetupBar onStart={start} />}
      <div className={running ? `${s.board} ${s.running}` : s.board} onClick={running ? stop : undefined}>
        <header className={s.head}>
          {/* Файла логотипа пока нет: в демо видно его место, на рабочем табло его не показываем. */}
          {DATA_SOURCE === 'demo' && <div className={s.logo}>Логотип клиники</div>}
          <div>
            <h1 className={s.hello}>Добро пожаловать</h1>
            <div className={s.date}>
              {weekday.format(new Date(now))}, {formatDayMonth(now)}
            </div>
          </div>
          <time className={s.clock}>{hhmm(now)}</time>
        </header>
        {online && board.data ? (
          <main className={s.rooms}>
            {board.data.rooms.map((r) => (
              <RoomCard key={r.id} room={r} />
            ))}
          </main>
        ) : (
          // Устаревшее приглашение отправит пациента в занятый кабинет: без связи не показываем ничего.
          <main className={s.noLink} role="status">
            <b>Табло временно не работает</b>
            <span>В кабинет вас пригласит администратор</span>
          </main>
        )}
        <footer className={s.foot}>
          <b>Пришли на приём? Отметьтесь на терминале или планшете.</b>
          <span>Мы приглашаем по времени записи, без имён.</span>
        </footer>
      </div>
    </div>
  );
}

function RoomCard({ room }: { room: BoardRoom }) {
  const invited = room.now.kind === 'invite';
  return (
    <section className={invited ? `${s.room} ${s.invited}` : s.room} aria-label={room.name}>
      <div className={s.roomHead}>
        <h2 className={s.roomName}>{room.name}</h2>
        {room.doctor && (
          <div className={s.doctor}>
            <b>{room.doctor.fullName}</b>
            <span>{room.doctor.specialty}</span>
          </div>
        )}
      </div>
      <div className={s.now} aria-live="polite">
        {/* Повторное приглашение — новый key: подсветка проигрывается заново. */}
        <NowText key={room.now.kind === 'invite' ? room.now.seq : room.now.kind} now={room.now} hasNext={room.next.length > 0} />
      </div>
      {room.next.length > 0 && (
        <div className={s.next}>
          <h3>Следующие по записи</h3>
          <ul>
            {room.next.map((v) => (
              <li key={v.start}>
                <time>{hhmm(v.start)}</time>
                <VisitText visit={v} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function NowText({ now, hasNext }: { now: BoardNow; hasNext: boolean }) {
  switch (now.kind) {
    case 'invite':
      return (
        <div className={s.invite}>
          <span>Запись на</span>
          <time>{hhmm(now.start)}</time>
          <b>Проходите в кабинет</b>
        </div>
      );
    case 'in_progress':
      return <b>Идёт приём</b>;
    case 'waiting':
      return <b>{hasNext ? 'Ожидайте приглашения' : 'Сейчас приёма нет'}</b>;
    case 'opens':
      return <b>Приём начнётся в {hhmm(now.at)}</b>;
    case 'closed':
      return <b>Приём на сегодня окончен</b>;
  }
}

/** Одна строка на визит, самое нужное пациенту: издалека второй ряд мелкого текста не прочитать. */
function VisitText({ visit }: { visit: BoardVisit }) {
  if (visit.delayedTo) return <span className={s.delay}>Задерживаемся, примерно в {hhmm(visit.delayedTo)}</span>;
  if (visit.arrived) return <span className={s.arrived}>Ожидайте приглашения</span>;
  if (visit.doctor) {
    return (
      <span>
        {visit.doctor.fullName}, {visit.doctor.specialty}
      </span>
    );
  }
  return <span>Ещё не отметились</span>;
}

/** Полоса для сотрудника, пока табло не включено. Пациенты её не видят. */
function SetupBar({ onStart }: { onStart: () => void }) {
  return (
    <div className={s.setup}>
      <Button variant="primary" onClick={onStart}>
        Включить табло
      </Button>
      <span>Откроется на весь экран, со звуком приглашения. Чтобы вернуться, нажмите Esc или щёлкните по табло.</span>
      {DATA_SOURCE === 'demo' && <DemoInvite />}
      <LinkButton to="/schedule">К расписанию</LinkButton>
    </div>
  );
}

/** В демо данные живут в одной вкладке, поэтому приглашение можно проверить прямо здесь. */
function DemoInvite() {
  const { today, can, user } = useSession();
  const day = useDay(today);
  const rooms = useDirectory().data?.rooms;
  const toast = useToast();
  const invite = useOperationalMutation((a: { id: string; version: number }) => api.invite(a.id, a.version));
  const visit = day.data?.appointments.find((a) => canInvite(a, today, can, user.doctorId));
  if (!visit) return null;
  return (
    <Button
      disabled={invite.isPending}
      onClick={() => {
        unlockSound();
        invite.mutate(visit, { onError: toast.fail });
      }}
    >
      Демо: пригласить {hhmm(visit.start)}, {rooms?.find((r) => r.id === visit.roomId)?.name.toLowerCase()}
    </Button>
  );
}

/** Часы на стене идут сами; в демо время зафиксировано вместе с данными. */
function useClock() {
  const session = useSession().now;
  const [now, setNow] = useState(session);
  useEffect(() => {
    if (DATA_SOURCE === 'demo') return;
    const timer = setInterval(() => {
      const p = clinicParts(new Date().toISOString());
      setNow(clinicIso(p.date, p.minuteOfDay));
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return DATA_SOURCE === 'demo' ? session : now;
}

/** Сигнал только на новое приглашение: открытие или перезагрузка страницы молчит. */
function useChime(board: Board | undefined) {
  const known = useRef<Set<string>>(undefined);
  useEffect(() => {
    if (!board) return;
    const invites = board.rooms.flatMap((r) => (r.now.kind === 'invite' ? [`${r.id} ${r.now.start} ${r.now.seq}`] : []));
    if (known.current && invites.some((i) => !known.current!.has(i))) chime();
    known.current = new Set(invites);
  }, [board]);
}

function useFullScreen() {
  const [running, setRunning] = useState(false);
  useEffect(() => {
    const onChange = () => !document.fullscreenElement && setRunning(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setRunning(false);
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  // Экран не должен гаснуть. Блокировка слетает, когда окно скрывают, поэтому берём её снова при возврате.
  useEffect(() => {
    if (!running) return;
    let lock: WakeLockSentinel | undefined;
    let done = false;
    const take = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock?.request('screen').then(
        (l) => (done ? void l.release() : (lock = l)),
        () => undefined,
      );
    };
    take();
    document.addEventListener('visibilitychange', take);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', take);
      void lock?.release();
    };
  }, [running]);

  return {
    running,
    start: () => {
      unlockSound();
      setRunning(true);
      // Внутри встроенной страницы полный экран может быть запрещён: табло всё равно займёт всё окно.
      document.documentElement.requestFullscreen?.().catch(() => undefined);
    },
    stop: () => {
      setRunning(false);
      if (document.fullscreenElement) void document.exitFullscreen();
    },
  };
}
