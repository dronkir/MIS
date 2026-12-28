import { useQuery } from '@tanstack/react-query';
import { cabinetApi } from '../../data/cabinet';
import { clinicParts } from '../../domain/time';
import { LinkButton } from '../../ui';
import logo from '../../ui/clinic-logo.jpg';
import { Cabinet } from './Cabinet';
import s from './cabinet.module.css';

/** Кабинет на демо-стенде: шапка и подвал изображают страницу сайта. На самом сайте их рисует Битрикс (embed.tsx). */
export function CabinetPage() {
  const info = useQuery({ queryKey: ['cabinet', 'info'], queryFn: cabinetApi.info });
  return (
    <div className={`${s.site} ${s.stand}`}>
      <DemoBar />
      <header className={s.head}>
        <img className={s.logo} src={logo} alt="Доступная стоматология" width={763} height={250} />
        {info.data && <span className={s.phone}>{info.data.clinicPhone}</span>}
      </header>
      <main className={s.page}>
        <Cabinet />
      </main>
      {info.data && <footer className={s.foot}>{info.data.clinicAddress} · приём с 9 до 22, перерыв с 15 до 16</footer>}
    </div>
  );
}

/** Полоса демо-стенда. На сайте клиники её нет. */
function DemoBar() {
  const session = useQuery({ queryKey: ['cabinet', 'session'], queryFn: cabinetApi.session });
  const person = session.data?.stage === 'ready' ? session.data.people[0] : undefined;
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
