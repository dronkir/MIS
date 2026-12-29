import type { ToPayItem } from '../../data/contract';
import { useToPay } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { hhmm } from '../../domain/time';
import { Badge, LinkButton } from '../../ui';
import s from './ToPayQueue.module.css';

/** К-4 ревью дизайна: врач закрыл приём, и пациент сразу виден в очереди на оплату. */
export function ToPayQueue({ cashOnly, compact }: { /** Только те, кто ждёт с наличными: остальные платят в киоске без ассистента. */ cashOnly?: boolean; compact?: boolean }) {
  const { data: all = [], isLoading } = useToPay();
  const data = cashOnly ? all.filter((q) => q.kiosk === 'cash') : all;
  if (isLoading || (cashOnly && data.length === 0)) return null;

  if (compact) return <CompactQueue data={data} />;

  return (
    <section aria-labelledby="to-pay-title" className={s.queue}>
      <div className={s.head}>
        <h2 id="to-pay-title">{cashOnly ? 'Ждут с наличными' : 'К оплате'}: {data.length}</h2>
        {!cashOnly && (
          <span className={s.note}>
            Врач закрыл приём. Картой и по СБП пациент платит в киоске сам, наличные принимает ассистент. Смену кассы нельзя закрыть, пока здесь есть визиты её кабинета: их оплачивают или переводят в долг с чеком.
          </span>
        )}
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
              <KioskNote kiosk={q.kiosk} />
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

function KioskNote({ kiosk }: Pick<ToPayItem, 'kiosk'>) {
  if (!kiosk) return null;
  return kiosk === 'cash' ? <Badge tone="warn">Ждёт с наличными</Badge> : <Badge tone="info">Платит в киоске</Badge>;
}

const dueOf = (q: ToPayItem) => q.visitDueKop + q.debtKop;

/** Над сеткой очередь занимает одну строку, сколько бы человек в ней ни было: список раскрывается поверх. */
function CompactQueue({ data }: { data: ToPayItem[] }) {
  if (data.length === 0) return <span className={s.none}>К оплате: никого</span>;
  const [only] = data;
  if (data.length === 1 && only) {
    return (
      <section aria-label="К оплате" className={s.line}>
        <span>
          К оплате: <b>{only.patientName}</b>, {formatKop(dueOf(only))}
        </span>
        <KioskNote kiosk={only.kiosk} />
        <LinkButton to={`/payment/${only.appointmentId}`} variant="primary">
          Принять оплату
        </LinkButton>
      </section>
    );
  }
  return (
    <details className={s.fold}>
      <summary className={s.line}>
        <span>
          <b>К оплате: {data.length}</b>, {formatKop(data.reduce((n, q) => n + dueOf(q), 0))} ▾
        </span>
      </summary>
      <ul className={s.popup}>
        {data.map((q) => (
          <li key={q.appointmentId} className={s.row}>
            <span className={s.name}>{q.patientName}</span>
            <span className={s.meta}>Приём закрыт в {hhmm(q.closedAt)}</span>
            <KioskNote kiosk={q.kiosk} />
            <span className={s.sum}>{formatKop(dueOf(q))}</span>
            <LinkButton to={`/payment/${q.appointmentId}`} variant="primary">
              Принять оплату
            </LinkButton>
          </li>
        ))}
      </ul>
    </details>
  );
}
