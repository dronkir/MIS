import { useEffect, useRef, useState } from 'react';
import { useSession } from '../../app/session';
import { api, DATA_SOURCE } from '../../data/api';
import { fatal, useOnline } from '../../data/connection';
import { DEMO_NOW } from '../../data/mock/fixtures';
import { useBoard, useDay, useDirectory, useOperationalMutation } from '../../data/queries';
import { canInvite } from '../../domain/appointment';
import type { Board, BoardNow, BoardRoom, BoardVisit } from '../../domain/board';
import { clinicIso, clinicParts, formatDayMonth, hhmm } from '../../domain/time';
import { Button, ErrorState, LinkButton, Loading, useToast } from '../../ui';
import clinicLogo from '../../ui/clinic-logo.jpg';
import { chime, unlockSound } from './chime';
import s from './board.module.css';

const weekday = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', weekday: 'long' });

/** Телевизор включается сам: после перебоя с питанием рядом может не быть сотрудника. */
const AUTO_START_MS = 15_000;

/** Табло на компьютере сотрудника. */
export const BoardPage = () => <BoardScreen />;

/** Табло для пациентов на экране в холле: на него только смотрят. Имён нет, приглашаем по времени записи. device — телевизор без сотрудника. */
export function BoardScreen({ device = false }: { device?: boolean }) {
  const board = useBoard();
  const online = useOnline();
  const now = useClock();
  const { running, start, stop } = useFullScreen(device && DATA_SOURCE === 'api' ? AUTO_START_MS : undefined);
  useChime(board.data);

  if (board.isLoading) return <Loading what="Загружаю табло" />;
  // Устройство отключили: DevicePage сейчас это узнает и попросит код.
  if (fatal(board.error)) return device ? <Loading what="Проверяю подключение" /> : <ErrorState error={board.error} />;

  return (
    <div className={s.screen}>
      {!running && <SetupBar onStart={start} device={device} />}
      <div className={running ? `${s.board} ${s.running}` : s.board} onClick={running ? stop : undefined}>
        <header className={s.head}>
          <img className={s.logo} src={clinicLogo} alt="Доступная стоматология" />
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
function SetupBar({ onStart, device }: { onStart: () => void; device: boolean }) {
  return (
    <div className={s.setup}>
      <Button variant="primary" onClick={onStart}>
        Включить табло
      </Button>
      <span>Откроется на весь экран, со звуком приглашения. Чтобы вернуться, нажмите Esc или щёлкните по табло.</span>
      {DATA_SOURCE === 'demo' && <DemoInvite />}
      {/* На настоящем телевизоре уходить некуда: другие разделы ему закрыты. */}
      {(!device || DATA_SOURCE === 'demo') && <LinkButton to="/schedule">К расписанию</LinkButton>}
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
  const [now, setNow] = useState(() => (DATA_SOURCE === 'demo' ? DEMO_NOW : clinicTimeNow()));
  useEffect(() => {
    if (DATA_SOURCE === 'demo') return;
    const timer = setInterval(() => setNow(clinicTimeNow()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
const clinicTimeNow = () => {
  const p = clinicParts(new Date().toISOString());
  return clinicIso(p.date, p.minuteOfDay);
};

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

function useFullScreen(autoStartMs?: number) {
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (running || !autoStartMs) return;
    // Звук и полный экран без нажатия браузер может не дать: для этого его запускают с ключами из README.
    const timer = setTimeout(() => {
      unlockSound();
      setRunning(true);
    }, autoStartMs);
    return () => clearTimeout(timer);
  }, [running, autoStartMs]);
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
