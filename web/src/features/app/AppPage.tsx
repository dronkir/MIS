import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { demoAppApi } from '../../data/app';
import { setDemoOffline } from '../../data/mock/demoNetwork';
import { clinicParts } from '../../domain/time';
import { Button, LinkButton } from '../../ui';
import { whenText } from '../cabinet/shared';
import { APP_SCOPE } from './client';
import { demoDevice, pressBack, tapReminder } from './demoDevice';
import type { HomeView } from './Home';
import { PatientApp } from './PatientApp';
import s from './app.module.css';

const HOMES: { id: HomeView; label: string }[] = [
  { id: 'menu', label: 'А. Меню' },
  { id: 'visit', label: 'Б. Ближайший визит' },
  { id: 'services', label: 'В. Сразу услуги' },
];

/** Приложение на демо-стенде: рамка телефона и кнопки, которые изображают сам телефон. */
export function AppPage() {
  const [params, setParams] = useSearchParams();
  const home = HOMES.find((h) => h.id === params.get('home'))?.id ?? 'menu';
  const [launch, setLaunch] = useState(0);
  const [offline, setOffline] = useState(false);
  const [push, setPush] = useState(false);
  const session = useQuery({ queryKey: [APP_SCOPE, 'session'], queryFn: () => demoAppApi.session() });
  const people = session.data?.stage === 'ready' ? session.data.people : [];
  const next = useQuery({
    queryKey: [APP_SCOPE, 'demo-next', people.map((p) => p.id).join()],
    queryFn: async () => (await Promise.all(people.map(async (p) => ((await demoAppApi.visits(p.id)).map((v) => ({ ...v, personId: p.id })))))).flat().filter((v) => ['booked', 'confirmed', 'cancel_requested'].includes(v.state)).sort((a, b) => a.start.localeCompare(b.start))[0] ?? null,
    enabled: people.length > 0,
  }).data;
  // Без согласия пациента напоминание не уходит.
  const allowed = useQuery({ queryKey: [APP_SCOPE, 'reminders', next?.personId], queryFn: () => demoAppApi.reminders(next!.personId), enabled: Boolean(next) }).data;
  useEffect(() => () => setDemoOffline(false), []);

  return (
    <div className={s.stand}>
      <div className={s.demo}>
        <span>
          <b>Демо приложения пациента.</b> Вход: +7 900 000-00-01 (дата рождения 14.05.1992), впервые с записью на сегодня: +7 900 000-00-03 (17.06.1994), или любой новый номер.
        </span>
        <label>
          Главный экран:{' '}
          <select value={home} onChange={(e) => setParams({ home: e.target.value }, { replace: true })}>
            {HOMES.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </select>
        </label>
        <Button
          onClick={() => {
            setPush(false);
            setLaunch(launch + 1);
          }}
        >
          Закрыть и открыть
        </Button>
        <Button onClick={() => pressBack()}>Кнопка «Назад» Android</Button>
        <Button disabled={!next || !allowed} title={next && !allowed ? 'Сначала включите напоминания в профиле' : undefined} onClick={() => setPush(true)}>
          Прислать напоминание
        </Button>
        <label>
          <input
            type="checkbox"
            checked={offline}
            onChange={(e) => {
              setOffline(e.target.checked);
              setDemoOffline(e.target.checked);
            }}
          />{' '}
          Нет связи
        </label>
        {next && <LinkButton to={`/schedule?date=${clinicParts(next.start).date}&visit=${next.id}`}>Эта запись в расписании</LinkButton>}
        <LinkButton to="/schedule">К расписанию</LinkButton>
      </div>
      <div className={s.phone}>
        {push && next && (
          <button
            type="button"
            className={s.push}
            onClick={() => {
              setPush(false);
              tapReminder();
            }}
          >
            <b>Доступная стоматология</b>
            <span>Ждём вас: {whenText(next.start)}. {next.canConfirm ? 'Нажмите, чтобы подтвердить визит.' : 'Нажмите, чтобы посмотреть запись.'}</span>
          </button>
        )}
        <PatientApp key={launch} home={home} api={demoAppApi} device={demoDevice} />
      </div>
    </div>
  );
}
