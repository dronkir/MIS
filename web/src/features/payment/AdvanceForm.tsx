import { useState } from 'react';
import { api } from '../../data/api';
import { formatKop, parseRub } from '../../domain/money';
import type { PaymentMethod, Receipt } from '../../domain/types';
import { Button, Card, TextField } from '../../ui';
import { CashReceived, isCashShort, MethodPicker, ReceiptList, useMoneyOperation, useShift } from './MoneyOperation';
import s from './payment.module.css';

/** КСС-02: аванс на счёт пациента без перечня услуг. */
export function AdvanceForm({ patientId, advanceKop }: { patientId: string; advanceKop: number }) {
  const { ready, notice, fiscalOnline } = useShift();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('card');
  const [received, setReceived] = useState('');
  const [done, setDone] = useState<Receipt[] | null>(null);
  const op = useMoneyOperation(api.payAdvance, (r) => {
    setDone(r);
    setAmount('');
    setReceived('');
  });
  const kop = parseRub(amount);
  const cash = method === 'cash';

  return (
    <Card aria-labelledby="advance-title">
      <h2 id="advance-title">Принять аванс</h2>
      <span>
        Сейчас на счёте: <b>{formatKop(advanceKop)}</b>
      </span>
      {done && <ReceiptList receipts={done} />}
      {notice}
      <MethodPicker value={method} onChange={setMethod} />
      <div className={s.amounts}>
        <TextField label="Сумма аванса, ₽" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {cash && kop > 0 && <CashReceived dueKop={kop} value={received} onChange={setReceived} />}
      </div>
      <span className={s.muted}>В чеке признак «Аванс», без перечня услуг. При оплате визита аванс зачтётся в услуги этого визита. Старый долг авансом не гасится, пока порядок не подтвердит бухгалтер.</span>
      {op.lostNotice}
      <div className={s.row}>
        <Button variant="primary" disabled={!ready || op.busy || kop === 0 || (cash && isCashShort(kop, received))} onClick={() => op.run({ patientId, tenders: [{ kind: method, amountKop: kop }], expectedAdvanceKop: advanceKop })}>
          {fiscalOnline ? 'Принять аванс' : 'Сохранить аванс без чека'}
          {kop > 0 && ` · ${formatKop(kop)}`}
        </Button>
      </div>
    </Card>
  );
}
