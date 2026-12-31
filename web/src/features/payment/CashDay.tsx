import { Fragment, useState } from 'react';
import type { CashDayShift, MethodSums } from '../../data/contract';
import { useCashDay } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { formatDate, hhmm } from '../../domain/time';
import { Badge, Button, Card, ErrorState, Loading, numClass, Table } from '../../ui';
import s from './payment.module.css';

const net = (x: CashDayShift) => ({ cash: x.received.cash - x.refunded.cash, cashless: cashless(x.received) - cashless(x.refunded) });
/** СБП проходит через терминал и считается вместе с картами. */
const cashless = (m: MethodSums) => m.card + m.sbp;

/** Смены всех касс за выбранный день. Только просмотр: деньги принимает смена, открытая сегодня. */
export function CashDay({ date }: { date: string }) {
  const { data, error } = useCashDay(date, true);
  const [open, setOpen] = useState<number | null>(null);
  if (error && !data) return <ErrorState error={error} />;
  if (!data) return <Loading />;
  const sums = data.shifts.map(net);
  const cash = sums.reduce((n, x) => n + x.cash, 0);
  const less = sums.reduce((n, x) => n + x.cashless, 0);
  return (
    <Card aria-labelledby="day-title">
      <h2 id="day-title">Все кассы за {formatDate(date)}</h2>
      <Table caption={`Смены всех касс за ${formatDate(date)}`}>
        <thead>
          <tr>
            <th>Касса</th>
            <th>Смена</th>
            <th className={numClass}>Наличные</th>
            <th className={numClass}>Карты и СБП</th>
            <th className={numClass}>Всего</th>
            <th>Z-отчёт</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {data.registers.map((r) => {
            const own = data.shifts.filter((x) => x.registerId === r.id);
            if (own.length === 0)
              return (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td colSpan={6}>
                    <span className={s.muted}>Смену не открывали</span>
                  </td>
                </tr>
              );
            return own.map((x) => {
              const { cash: c, cashless: l } = net(x);
              return (
                <Fragment key={x.number}>
                  <tr>
                    <td>{r.name}</td>
                    <td>
                      № {x.number}
                      <span className={s.muted}>
                        {hhmm(x.openedAt)}–{x.closedAt ? hhmm(x.closedAt) : 'сейчас'}, {x.cashier}
                      </span>
                    </td>
                    <td className={numClass}>{formatKop(c)}</td>
                    <td className={numClass}>{formatKop(l)}</td>
                    <td className={numClass}>
                      <b>{formatKop(c + l)}</b>
                    </td>
                    <td>
                      <ZState shift={x} />
                    </td>
                    <td>
                      <Button
                        disabled={x.receipts.length === 0}
                        aria-expanded={open === x.number}
                        aria-label={`Чеки смены № ${x.number}: ${x.receipts.length}`}
                        onClick={() => setOpen(open === x.number ? null : x.number)}
                      >
                        Чеки: {x.receipts.length}
                      </Button>
                    </td>
                  </tr>
                  {open === x.number && (
                    <tr>
                      <td colSpan={7}>
                        <Receipts shift={x} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            });
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>
              <b>Итого по клинике</b>
            </td>
            <td className={numClass}>{formatKop(cash)}</td>
            <td className={numClass}>{formatKop(less)}</td>
            <td className={numClass}>
              <b>{formatKop(cash + less)}</b>
            </td>
            <td colSpan={2} />
          </tr>
        </tfoot>
      </Table>
      <span className={s.muted}>Суммы за вычетом возвратов, по данным МиниМис.</span>
    </Card>
  );
}

function ZState({ shift }: { shift: CashDayShift }) {
  if (!shift.zReport) return <Badge tone="info">Смена открыта</Badge>;
  const { cash, cashless: less } = net(shift);
  const diff = cash + less - shift.zReport.cash - cashless(shift.zReport);
  const byMethod = cash !== shift.zReport.cash || less !== cashless(shift.zReport);
  if (!byMethod) return <Badge tone="ok">Сходится</Badge>;
  const lost = shift.receipts.filter((r) => !r.printed).length;
  return (
    <>
      <Badge tone="danger">{diff === 0 ? 'Не сходится по способам оплаты' : `Расходится на ${formatKop(Math.abs(diff))}`}</Badge>
      {lost > 0 && <span className={s.muted}>Не напечатано чеков: {lost}</span>}
    </>
  );
}

function Receipts({ shift }: { shift: CashDayShift }) {
  return (
    <Table caption={`Чеки смены № ${shift.number}`}>
      <thead>
        <tr>
          <th>Чек</th>
          <th>Пациент</th>
          <th>Признак расчёта</th>
          <th className={numClass}>Наличные</th>
          <th className={numClass}>Карты и СБП</th>
          <th>Печать</th>
        </tr>
      </thead>
      <tbody>
        {shift.receipts.map((r) => (
          <tr key={r.id}>
            <td>
              № {r.number}
              <span className={s.muted}>{hhmm(r.at)}</span>
            </td>
            <td>{r.patientName}</td>
            <td>
              {r.refund && 'Возврат. '}
              {r.attribute}
            </td>
            <td className={numClass}>{formatKop(r.refund ? -r.cashKop : r.cashKop)}</td>
            <td className={numClass}>{formatKop(r.refund ? -r.cashlessKop : r.cashlessKop)}</td>
            <td>{r.printed ? 'Напечатан' : <Badge tone="danger">Не напечатан</Badge>}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
