import { kioskCashbox } from '../../data/kiosk';
import { useKioskCashbox, useOperationalMutation } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { KIOSK_REGISTER_NAME } from '../../domain/types';
import { Badge, Button, Callout, Card, useToast } from '../../ui';
import s from './payment.module.css';

/** Касса киоска: своя смена, наличных нет. Здесь же проверяют оплаты, на которые банк не ответил. */
export function KioskCashbox() {
  const { data, refetch } = useKioskCashbox();
  const toast = useToast();
  const resolve = useOperationalMutation(kioskCashbox.resolve);
  if (!data) return null;
  const done = (id: string, paid: boolean) =>
    resolve.mutate({ id, paid }, { onSuccess: () => toast.notify(paid ? 'Оплата проведена, чек пробит в киоске.' : 'Пациент может заплатить снова.'), onError: toast.fail, onSettled: () => void refetch() });
  return (
    <Card aria-labelledby="kiosk-cash-title" accent={data.doubts.length > 0}>
      <div className={s.row}>
        <h2 id="kiosk-cash-title">Касса: {KIOSK_REGISTER_NAME}</h2>
        <Badge tone={data.online ? 'ok' : 'danger'}>{data.online ? 'Касса киоска на связи' : 'Касса киоска недоступна'}</Badge>
      </div>
      <span>
        За сегодня через терминал: <b>{formatKop(data.card)}</b>, оплат {data.receipts}.
      </span>
      <span className={s.muted}>Наличных здесь нет, в смены касс в кабинетах эти деньги не входят. Своя смена киоска открывается с первой оплатой и закрывается ночью.</span>
      {data.doubts.map((d) => (
        <Callout key={d.id} tone="danger">
          <b>
            {d.patientName}: {formatKop(d.amountKop)}. Банк не ответил.
          </b>{' '}
          Найдите операцию в терминале киоска или в кабинете банка. До проверки этот приём оплатить нельзя.
          <div className={s.row}>
            <Button variant="primary" disabled={resolve.isPending} onClick={() => done(d.id, true)}>
              Деньги пришли
            </Button>
            <Button disabled={resolve.isPending} onClick={() => done(d.id, false)}>
              Деньги не списаны
            </Button>
          </div>
        </Callout>
      ))}
    </Card>
  );
}
