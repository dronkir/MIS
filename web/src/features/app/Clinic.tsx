import type { CabinetInfo } from '../../domain/cabinet';
import { telHref } from '../../domain/masks';
import { Callout, Card } from '../../ui';
import s from './app.module.css';

export function Clinic({ info }: { info: CabinetInfo }) {
  return (
    <>
      <h1>Клиника</h1>
      <Callout tone="warn" title="Сильная боль, отёк или температура">
        <span>Не ждите записи, позвоните: администратор найдёт ближайшее время.</span>
      </Callout>
      <Card>
        <dl className={s.facts}>
          <dt>Телефон</dt>
          <dd>{info.clinicPhone}</dd>
          <dt>Адрес</dt>
          <dd>{info.clinicAddress}</dd>
          <dt>Часы работы</dt>
          <dd>С 9 до 22, перерыв с 15 до 16</dd>
        </dl>
        <a className={s.link} href={telHref(info.clinicPhone)}>
          Позвонить
        </a>
        <a className={s.linkSecond} href={`https://yandex.ru/maps/?text=${encodeURIComponent(info.clinicAddress)}`} target="_blank" rel="noreferrer">
          Как добраться
        </a>
      </Card>
      <Card>
        <h2>На первый приём</h2>
        <ul className={s.list}>
          <li>Возьмите паспорт и придите на 15 минут раньше.</li>
          <li>С ребёнком должен прийти родитель или законный представитель со своим паспортом.</li>
          <li>Если есть снимки зубов, возьмите их с собой.</li>
        </ul>
      </Card>
    </>
  );
}
