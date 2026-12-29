import { useState } from 'react';
import { useSession } from '../../app/session';
import { kioskClinicPhone, setKioskDemo } from '../../data/kiosk';
import type { KioskBank } from '../../domain/kiosk';
import { LinkButton } from '../../ui';
import { Kiosk } from './Kiosk';
import s from './kiosk.module.css';

const PEOPLE = [
  { who: 'Документы есть', phone: '+7 900 000-00-22', birth: '24.12.1984' },
  { who: 'Впервые, данных нет', phone: '+7 900 000-00-03', birth: '17.06.1994' },
  { who: 'Впервые, данные прислал заранее', phone: '+7 900 000-00-02', birth: '21.09.1992' },
  { who: 'Записаться к врачу впервые', phone: '+7 900 555-00-01', birth: '01.01.1990' },
  { who: 'Оплатить приём и долг', phone: '+7 900 000-00-01', birth: '14.05.1992' },
];
const BANK: Record<KioskBank, string> = {
  ok: 'проходит',
  declined: 'банк отказал',
  lost: 'банк не ответил',
  no_receipt: 'прошла, чек не пробит',
  no_register: 'касса киоска не на связи',
};

/** Киоск на демо-стенде. Полосы сверху на самом устройстве не будет. */
export function KioskPage() {
  const { now, today } = useSession();
  const [portrait, setPortrait] = useState(true);
  return (
    <div className={s.stand}>
      <div className={s.demo}>
        <b>Демо, для проверки введите:</b>
        <ul>
          {PEOPLE.map((p) => (
            <li key={p.phone}>
              {p.who}: <b>{p.phone}</b>, {p.birth}
            </li>
          ))}
        </ul>
        <label>
          <input type="checkbox" checked={portrait} onChange={(e) => setPortrait(e.target.checked)} /> Вертикальный экран
        </label>
        <label>
          Оплата:{' '}
          <select defaultValue="ok" onChange={(e) => setKioskDemo({ bank: e.target.value as KioskBank })}>
            {Object.entries(BANK).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <LinkButton to="/schedule">К расписанию</LinkButton>
        <LinkButton to="/board">К табло</LinkButton>
      </div>
      <div className={portrait ? `${s.frame} ${s.portrait}` : s.frame}>
        <Kiosk now={now} today={today} clinicPhone={kioskClinicPhone} />
      </div>
    </div>
  );
}
