import { useState } from 'react';
import { api } from '../../data/api';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import type { PaymentMethod, Receipt } from '../../domain/types';
import { Button, Card, TextField } from '../../ui';
import { CashReceived, isCashShort, MethodPicker, ReceiptList, useMoneyOperation, useShift } from './MoneyOperation';
import s from './payment.module.css';

/** Старый долг принимают из карточки пациента, отдельно от оплаты визита. Можно частями. */
export function DebtForm({ patientId, debtKop }: { patientId: string; debtKop: number }) {
  const { ready, notice, fiscalOnline } = useShift();
  /** Пусто — весь долг. */
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('card');
  const [received, setReceived] = useState('');
  const [done, setDone] = useState<Receipt[] | null>(null);
  const op = useMoneyOperation(api.payDebt, (r) => {
    setDone(r);
    setAmount('');
    setReceived('');
  });
  const kop = amount === '' ? debtKop : parseRub(amount);
  const cash = method === 'cash';
  const over = kop > debtKop;

  return (
    <Card aria-labelledby="debt-title">
      <h2 id="debt-title">Погасить долг</h2>
      <span>
        Долг: <b>{formatKop(debtKop)}</b>
      </span>
      {done && <ReceiptList receipts={done} />}
      {(debtKop > 0 || op.busy) && (
        <>
          {notice}
          <MethodPicker value={method} onChange={setMethod} />
          <div className={s.amounts}>
            <TextField label="Сумма, ₽" inputMode="decimal" value={amount === '' ? kopToInput(debtKop) : amount} onChange={(e) => setAmount(e.target.value)} hint="Можно принять часть долга." error={over ? 'Больше долга. Излишек оформите авансом.' : undefined} />
            {cash && kop > 0 && <CashReceived dueKop={kop} value={received} onChange={setReceived} />}
          </div>
          <span className={s.muted}>В чеке признак «Оплата кредита».</span>
          {op.lostNotice}
          <div className={s.row}>
            <Button variant="primary" disabled={!ready || op.busy || kop === 0 || over || (cash && isCashShort(kop, received))} onClick={() => op.run({ patientId, tenders: [{ kind: method, amountKop: kop }], expectedDebtKop: debtKop })}>
              {fiscalOnline ? 'Принять' : 'Сохранить без чека'} · {formatKop(kop)}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}
