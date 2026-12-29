import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { isLost } from '../../data/connection';
import { ApiError, type MoneyOperation } from '../../data/contract';
import { useClinicStatus, useInvalidateOperational } from '../../data/queries';
import { changeKop } from '../../domain/fiscal';
import { formatKop, parseRub } from '../../domain/money';
import type { PaymentMethod, Receipt } from '../../domain/types';
import { Button, Callout, LinkButton, Segmented, TextField, useToast } from '../../ui';
import s from './payment.module.css';

export const METHOD_LABEL: Record<string, string> = { cash: 'наличные', card: 'карта', sbp: 'СБП', advance: 'зачёт аванса' };

/** Ответа нет или он пришёл не от приложения: операция могла пройти. */
const outcomeUnknown = (e: unknown) => !(e instanceof ApiError) || isLost(e);

/**
 * Денежная операция. Двойной клик и повтор уходят с тем же ключом, поэтому деньги не спишутся дважды.
 * Если ответ потерян, экран не даёт начать заново, а предлагает повторить ту же операцию.
 */
export function useMoneyOperation<T extends MoneyOperation>(send: (input: T) => Promise<Receipt[]>, onDone: (receipts: Receipt[]) => void) {
  const toast = useToast();
  const invalidate = useInvalidateOperational();
  const key = useRef(crypto.randomUUID());
  const [lost, setLost] = useState<T | null>(null);
  const m = useMutation({
    mutationFn: send,
    // Без сети запрос не должен ждать её молча и уйти позже сам.
    networkMode: 'always',
    onSuccess: (receipts) => {
      setLost(null);
      key.current = crypto.randomUUID();
      onDone(receipts);
      return invalidate();
    },
    onError: (e, input) => {
      if (outcomeUnknown(e)) return setLost(input);
      setLost(null);
      key.current = crypto.randomUUID();
      toast.fail(e);
      void invalidate(); // сумма или смена на экране могли устареть
    },
  });
  return {
    run: (input: Omit<T, 'idempotencyKey'>) => m.mutate({ ...input, idempotencyKey: key.current } as T),
    busy: m.isPending || lost !== null,
    lostNotice: lost && (
      <Callout tone="danger" role="alert" title="Ответ сервера не получен">
        Операция могла пройти. Не проводите карту ещё раз и не принимайте деньги повторно. Нажмите кнопку: если операция уже прошла, сервер вернёт готовый чек, второй не появится.
        <div className={s.calloutAction}>
          <Button variant="primary" disabled={m.isPending} onClick={() => m.mutate(lost)}>
            Проверить и завершить
          </Button>
        </div>
      </Callout>
    ),
  };
}

/** Деньги принимаются только в открытую смену младше суток. */
export function useShift() {
  const status = useClinicStatus().data;
  const shift = status?.cashShift;
  const ready = Boolean(shift && !shift.expired);
  const register = status?.registers?.find((r) => r.current)?.name;
  const unchosen = Boolean(status?.registers) && !register;
  return {
    ready,
    fiscalOnline: Boolean(status?.fiscalOnline),
    shift,
    register,
    notice: status && !ready && (
      <Callout tone="danger" title={unchosen ? 'Касса не выбрана' : shift ? 'Смена открыта больше суток' : 'Кассовая смена закрыта'}>
        {unchosen ? 'Выберите кассу своего кабинета, чтобы деньги попали в неё.' : shift ? 'Касса не пробьёт чек. Закройте смену и откройте новую.' : 'Откройте смену, чтобы проводить деньги.'}
        <div className={s.calloutAction}>
          <LinkButton to="/cashbox">{unchosen ? 'Выбрать кассу' : 'Перейти к смене'}</LinkButton>
        </div>
      </Callout>
    ),
  };
}

export function ReceiptList({ receipts }: { receipts: Receipt[] }) {
  return (
    <>
      {receipts.map((r) => (
        <div key={r.id} className={s.receipt}>
          <b>
            {r.refund ? 'Чек возврата' : 'Чек'} № {r.number}
            {r.status === 'pending' && ': печатается'}
            {r.status === 'needs_correction' && ': не пробит, нужен чек коррекции'}
          </b>
          {r.lines.map((l, i) => (
            <span key={i}>
              {l.name}: {formatKop(l.amountKop)} · «{l.attribute}»
            </span>
          ))}
          <span className={s.muted}>
            {r.refund ? 'Вернули' : 'Оплата'}: {[...(r.advanceKop ? [{ method: 'advance', amountKop: r.advanceKop }] : []), ...r.tenders].map((t) => `${METHOD_LABEL[t.method]} ${formatKop(t.amountKop)}`).join(' + ') || 'без денег'}
          </span>
        </div>
      ))}
    </>
  );
}

/** Наличные: сколько дали и какая сдача. */
export function CashReceived({ dueKop, value, onChange }: { dueKop: number; value: string; onChange: (v: string) => void }) {
  const short = isCashShort(dueKop, value);
  return (
    <>
      <TextField label="Наличные, получено, ₽" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} error={short ? 'Получено меньше, чем нужно наличными' : undefined} />
      {value !== '' && !short && (
        <div className={s.change}>
          <span>Сдача</span>
          <b>{formatKop(changeKop(dueKop, parseRub(value)))}</b>
        </div>
      )}
    </>
  );
}
export const isCashShort = (dueKop: number, received: string) => received !== '' && parseRub(received) < dueKop;

export function MethodPicker({ value, onChange }: { value: PaymentMethod; onChange: (m: PaymentMethod) => void }) {
  return (
    <Segmented
      legend="Способ оплаты"
      value={value}
      onChange={onChange}
      options={[
        { value: 'cash', label: 'Наличные' },
        { value: 'card', label: 'Карта' },
        { value: 'sbp', label: 'СБП (QR)' },
      ]}
    />
  );
}
