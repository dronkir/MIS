import { useRef, useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { FinanceView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, MATERIALS_CATEGORY, type AccountKind, type FinKind } from '../../domain/finance';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { addDays, formatDate } from '../../domain/time';
import { Button, Callout, Card, SelectField, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

const TITLE: Record<FinKind, string> = { income: 'Новое поступление', expense: 'Новое списание', transfer: 'Новое перемещение' };

export function OperationForm({ kind, view, supplyId: initialSupply, onDone }: { kind: FinKind; view: FinanceView; supplyId?: string; onDone: () => void }) {
  const { today } = useSession();
  const toast = useToast();
  const payable = view.payables.find((p) => p.supplyId === initialSupply);
  const [date, setDate] = useState(today);
  const accountOf = (k: AccountKind) => (view.accounts.find((a) => a.kind === k) ?? view.accounts[0]).id;
  const [accountId, setAccountId] = useState(accountOf(kind === 'transfer' ? 'transit' : 'bank'));
  const [toAccountId, setToAccountId] = useState(accountOf('bank'));
  const [amount, setAmount] = useState(payable ? kopToInput(payable.dueKop) : '');
  const [fee, setFee] = useState('');
  const [category, setCategory] = useState(payable ? MATERIALS_CATEGORY : '');
  const [supplyId, setSupplyId] = useState(payable?.supplyId ?? '');
  const [counterparty, setCounterparty] = useState('');
  const [comment, setComment] = useState('');
  // Один ключ на форму: двойной клик или повтор после сбоя не проведёт операцию дважды.
  const key = useRef(crypto.randomUUID());
  const create = useOperationalMutation(api.createFinOperation);

  const amountKop = parseRub(amount);
  const account = view.accounts.find((a) => a.id === accountId);
  const till = [account, kind === 'transfer' ? view.accounts.find((a) => a.id === toAccountId) : undefined].find((a) => a?.kind === 'till');
  const payables = view.payables.filter((p) => p.checked && p.dueKop > 0);
  const prepayment = kind === 'expense' && category === MATERIALS_CATEGORY && !supplyId;
  const ready = amountKop > 0 && Boolean(date) && (kind === 'transfer' ? accountId !== toAccountId : Boolean(category)) && !(prepayment && !counterparty.trim());

  const submit = () =>
    create.mutate(
      {
        kind,
        date,
        accountId,
        amountKop,
        comment,
        idempotencyKey: key.current,
        ...(kind === 'transfer' ? { toAccountId, feeKop: parseRub(fee) } : { category, counterparty, supplyId: category === MATERIALS_CATEGORY && supplyId ? supplyId : undefined }),
      },
      {
        onSuccess: () => {
          toast.notify('Операция проведена.');
          onDone();
        },
        onError: toast.fail,
      },
    );

  const accountOptions = view.accounts.map((a) => (
    <option key={a.id} value={a.id}>
      {a.name}
    </option>
  ));

  return (
    <Card accent aria-labelledby="fin-form">
      <h2 id="fin-form">{TITLE[kind]}</h2>
      <div className={s.grid}>
        <TextField label="Дата *" type="date" value={date} min={view.closedThrough ? addDays(view.closedThrough, 1) : view.startDate} max={today} onChange={(e) => setDate(e.target.value)} />
        {kind !== 'transfer' && (
          <SelectField label="Статья *" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">— выберите —</option>
            {(kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </SelectField>
        )}
        <SelectField
          label={kind === 'income' ? 'На какой счёт *' : 'С какого счёта *'}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          hint={kind !== 'income' && account ? `Сейчас на счёте ${formatKop(account.balanceKop)}` : undefined}
        >
          {accountOptions}
        </SelectField>
        {kind === 'transfer' && (
          <SelectField label="На какой счёт *" value={toAccountId} onChange={(e) => setToAccountId(e.target.value)} error={accountId === toAccountId ? 'Счета должны быть разными' : undefined}>
            {accountOptions}
          </SelectField>
        )}
        {kind === 'expense' && category === MATERIALS_CATEGORY && (
          <SelectField
            label="Поставка"
            value={supplyId}
            onChange={(e) => {
              setSupplyId(e.target.value);
              const p = payables.find((x) => x.supplyId === e.target.value);
              if (p) setAmount(kopToInput(p.dueKop));
            }}
            hint="В списке только поставки со сверенными ценами."
          >
            <option value="">Без привязки (предоплата)</option>
            {payables.map((p) => (
              <option key={p.supplyId} value={p.supplyId}>
                {p.supplier}, № {p.invoiceNo} от {formatDate(p.date)}: {formatKop(p.dueKop)}
              </option>
            ))}
          </SelectField>
        )}
        <TextField label={kind === 'transfer' ? 'Сумма зачисления, ₽ *' : 'Сумма, ₽ *'} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {kind === 'transfer' && <TextField label="Комиссия банка, ₽" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} hint="Спишется со счёта-источника сверх суммы зачисления." />}
        {kind !== 'transfer' && !(category === MATERIALS_CATEGORY && supplyId) && (
          <>
            <TextField
              label={kind === 'income' ? 'От кого' : prepayment ? 'Поставщик *' : 'Кому'}
              value={counterparty}
              onChange={(e) => setCounterparty(e.target.value)}
              list={prepayment ? 'fin-suppliers' : undefined}
              hint={prepayment ? 'Выберите из списка: предоплата зачтётся в поставку этого поставщика.' : undefined}
            />
            <datalist id="fin-suppliers">
              {view.suppliers.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          </>
        )}
        <TextField label={category === 'Прочее' ? 'Комментарий *' : 'Комментарий'} value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      {till && (
        <Callout tone="warn">{till.name}. Внесение и выдачу наличных проведите и на ККТ этого кабинета, иначе Z-отчёт не сойдётся с остатком.</Callout>
      )}
      <div className={s.formActions}>
        <Button variant="primary" onClick={submit} disabled={!ready || create.isPending}>
          Провести
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
