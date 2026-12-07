import { useToPay } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { hhmm } from '../../domain/time';
import { LinkButton } from '../../ui';
import s from './ToPayQueue.module.css';

/** К-4 ревью дизайна: врач закрыл приём — администратор сразу видит пациента в очереди на оплату. */
export function ToPayQueue({ hideWhenEmpty }: { hideWhenEmpty?: boolean }) {
  const { data = [], isLoading } = useToPay();
  if (isLoading || (hideWhenEmpty && data.length === 0)) return null;

  return (
    <section aria-labelledby="to-pay-title" className={s.queue}>
      <div className={s.head}>
        <h2 id="to-pay-title">К оплате: {data.length}</h2>
        <span className={s.note}>
          Врач закрыл приём, пациент идёт на ресепшен. Кассу нельзя закрыть, пока здесь кто-то есть: визит оплачивается или переводится в долг с чеком.
        </span>
      </div>
      {data.length === 0 ? (
        <p className={s.empty}>Очередь пуста.</p>
      ) : (
        <ul className={s.list}>
          {data.map((q) => (
            <li key={q.appointmentId} className={s.row}>
              <span className={s.name}>{q.patientName}</span>
              <span className={s.meta}>
                {q.doctorName}, {q.roomName.toLowerCase()}
              </span>
              <span className={s.meta}>Приём закрыт в {hhmm(q.closedAt)}</span>
              <span className={s.sum}>
                {formatKop(q.visitDueKop + q.debtKop)}
                {q.debtKop > 0 && <span className={s.debt}> (в т. ч. долг {formatKop(q.debtKop)})</span>}
              </span>
              <LinkButton to={`/payment/${q.appointmentId}`} variant="primary">
                Принять оплату
              </LinkButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
