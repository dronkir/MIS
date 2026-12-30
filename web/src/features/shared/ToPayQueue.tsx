import type { ToPayItem } from '../../data/contract';
import { useToPay } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { hhmm } from '../../domain/time';
import { Badge, Button, LinkButton, useToast } from '../../ui';
import { debtLink } from '../payment/debtLink';
import { useConfirmedCredit } from '../payment/useConfirmedCredit';
import s from './ToPayQueue.module.css';

/** К-4 ревью дизайна: врач закрыл приём, и пациент сразу виден в очереди на оплату. */
export function ToPayQueue({ cashOnly, compact, full }: { /** Только те, кто ждёт с наличными: остальные платят в киоске сами. */ cashOnly?: boolean; compact?: boolean; /** Раздел «Касса»: здесь же визит переводят в долг. */ full?: boolean }) {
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
            Приём закрыт, а оплаты в приёме не было. Пациент платит в киоске через терминал или у врача. Смену кассы нельзя закрыть, пока здесь есть визиты её кабинета: их оплачивают или переводят в долг с чеком.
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
              <span className={s.sum}>{formatKop(dueOf(q))}</span>
              {full && q.visitDueKop > 0 && <ToDebt item={q} />}
              <PayLink item={q} />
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

/** Визит и старый долг принимают порознь. Без визита в очереди стоит только тот, кто хочет отдать долг наличными. */
const dueOf = (q: ToPayItem) => q.visitDueKop || q.debtKop;

function PayLink({ item: q }: { item: ToPayItem }) {
  return q.visitDueKop > 0 ? (
    <LinkButton to={`/payment/${q.appointmentId}`} variant="primary">
      Принять оплату
    </LinkButton>
  ) : (
    <LinkButton to={debtLink(q.patientId)} variant="primary">
      Принять долг
    </LinkButton>
  );
}

function ToDebt({ item: q }: { item: ToPayItem }) {
  const toast = useToast();
  const credit = useConfirmedCredit({ patientName: q.patientName, dueKop: q.visitDueKop });
  return (
    <>
      <Button disabled={credit.isPending || q.kiosk === 'paying'} onClick={() => credit.mutate(q.appointmentId, { onSuccess: () => toast.notify('Визит переведён в долг.'), onError: toast.fail })}>
        Перевести в долг
      </Button>
      {credit.dialog}
    </>
  );
}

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
        <PayLink item={only} />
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
            <PayLink item={q} />
          </li>
        ))}
      </ul>
    </details>
  );
}
