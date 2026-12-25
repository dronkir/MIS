import { useState } from 'react';
import { api } from '../../data/api';
import { fatal } from '../../data/connection';
import type { Refundable } from '../../data/contract';
import { useRefundable } from '../../data/queries';
import { takeFrom } from '../../domain/fiscal';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { formatDate } from '../../domain/time';
import type { Receipt } from '../../domain/types';
import { Button, Callout, Card, Empty, ErrorState, Loading, numClass, Table, TextField } from '../../ui';
import { METHOD_LABEL, ReceiptList, useMoneyOperation, useShift } from './MoneyOperation';
import s from './payment.module.css';

/** КСС-06: возврат делает только управляющая, под своей учётной записью. */
export function RefundForm({ patientId }: { patientId: string }) {
  const { data, isLoading, error } = useRefundable(patientId);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [done, setDone] = useState<Receipt[] | null>(null);
  if (isLoading) return <Loading />;
  if (fatal(error) || !data) return <ErrorState error={error} />;
  const chosen = data.find((p) => p.paymentId === paymentId);

  return (
    <Card aria-labelledby="refund-title">
      <h2 id="refund-title">Возврат</h2>
      {done && <ReceiptList receipts={done} />}
      {data.length === 0 ? (
        <Empty>Оплат, по которым можно вернуть деньги, нет.</Empty>
      ) : (
        <Table caption="Оплаты, по которым можно вернуть деньги">
          <thead>
            <tr>
              <th>Дата</th>
              <th>За что</th>
              <th className={numClass}>Можно вернуть</th>
              <th>
                <span className="visually-hidden">Действия</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((p) => (
              <tr key={p.paymentId}>
                <td>{formatDate(p.at)}</td>
                <td>{p.lines.map((l) => l.name).join(', ')}</td>
                <td className={numClass}>{formatKop(p.leftKop)}</td>
                <td>
                  <Button aria-pressed={p.paymentId === paymentId} onClick={() => { setPaymentId(p.paymentId); setDone(null); }}>
                    {p.paymentId === paymentId ? 'Выбрано' : 'Выбрать'}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {paymentId && (
        <RefundLines
          key={paymentId}
          payment={chosen}
          onDone={(r) => {
            setDone(r);
            setPaymentId(null);
          }}
        />
      )}
    </Card>
  );
}

/** payment пропадает из списка, если возврат прошёл, а ответ потерялся: форма остаётся, чтобы завершить операцию. */
function RefundLines({ payment, onDone }: { payment?: Refundable; onDone: (r: Receipt[]) => void }) {
  const { ready, notice } = useShift();
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const op = useMoneyOperation(api.refund, onDone);
  const lines = (payment?.lines ?? []).map((l) => {
    const id = l.renderedServiceId ?? 'advance';
    const text = amounts[id] ?? kopToInput(l.leftKop);
    return { ...l, id, text, amountKop: parseRub(text) };
  });
  const total = lines.reduce((n, l) => n + l.amountKop, 0);
  const over = lines.some((l) => l.amountKop > l.leftKop);
  const back = payment ? takeFrom(payment.tenders)(total) : [];

  return (
    <>
      <div className={s.amounts}>
        {lines.map((l) => (
          <TextField
            key={l.id}
            label={`${l.name}, ₽`}
            inputMode="decimal"
            value={l.text}
            onChange={(e) => setAmounts((a) => ({ ...a, [l.id]: e.target.value }))}
            hint={`Не больше ${formatKop(l.leftKop)}`}
            error={l.amountKop > l.leftKop ? `Можно вернуть не больше ${formatKop(l.leftKop)}` : undefined}
          />
        ))}
      </div>
      <TextField label="Причина возврата *" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      {total > 0 && !over && (
        <Callout tone="info">
          Вернётся тем же способом, каким платили: {back.map((t) => `${t.kind === 'advance' ? 'на счёт аванса' : METHOD_LABEL[t.kind]} ${formatKop(t.amountKop)}`).join(' + ')}.
          {payment?.kind === 'payment' && ' Цена услуги снизится на эту сумму, новый долг не появится.'}
        </Callout>
      )}
      {notice}
      {op.lostNotice}
      <div className={s.row}>
        <Button
          variant="primary"
          disabled={!payment || !ready || op.busy || total === 0 || over || !reason.trim()}
          onClick={() =>
            payment &&
            op.run({
              paymentId: payment.paymentId,
              lines: lines.filter((l) => l.amountKop > 0).map(({ renderedServiceId, amountKop }) => ({ renderedServiceId, amountKop })),
              reason: reason.trim(),
              expectedLeftKop: payment.leftKop,
            })
          }
        >
          Вернуть {total > 0 && formatKop(total)}
        </Button>
      </div>
    </>
  );
}
