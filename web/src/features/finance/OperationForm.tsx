import { useRef, useState } from 'react';
import { useSession } from '../../app/session';
import { api, DATA_SOURCE } from '../../data/api';
import type { FinanceView } from '../../data/contract';
import { useOperationalMutation, usePatients } from '../../data/queries';
import { EXPENSE_CATEGORIES, FEE_CATEGORY, INCOME_CATEGORIES, MATERIALS_CATEGORY, NO_SUPPLIER_CATEGORIES, SUPPLIER_REFUND_CATEGORY, type AccountKind, type FinKind } from '../../domain/finance';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { addDays, formatDate } from '../../domain/time';
import { KIOSK_REGISTER_NAME } from '../../domain/types';
import { Button, Callout, Card, SelectField, TextField, useDebounced, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

const TITLE: Record<FinKind, string> = { income: 'Новое поступление', expense: 'Новое списание', transfer: 'Новое перемещение' };

/** Кто заплатил. По статье «Прочее» деньги чаще приносит пациент, взнос и заём — собственник или банк. */
type Payer = 'patient' | 'supplier' | 'other';
const payerOf = (category: string): Payer => (category === SUPPLIER_REFUND_CATEGORY ? 'supplier' : category === '' || category === 'Прочее' ? 'patient' : 'other');
const NEW_SUPPLIER = '+new';

export function OperationForm({ kind, view, supplyId: initialSupply, onDone }: { kind: FinKind; view: FinanceView; supplyId?: string; onDone: () => void }) {
  const { today } = useSession();
  const toast = useToast();
  const payable = view.payables.find((p) => p.supplyId === initialSupply);
  const [date, setDate] = useState(today);
  const accountOf = (k: AccountKind) => view.accounts.find((a) => a.kind === k)?.id ?? '';
  // Кассу выбирают сами: подставленная по умолчанию легко проводит деньги не через тот ящик.
  const [accountId, setAccountId] = useState(payable ? accountOf('bank') : '');
  const [toAccountId, setToAccountId] = useState('');
  const [amount, setAmount] = useState(payable ? kopToInput(payable.dueKop) : '');
  const [category, setCategory] = useState(payable ? MATERIALS_CATEGORY : '');
  const [supplyId, setSupplyId] = useState(payable?.supplyId ?? '');
  const [payer, setPayer] = useState<Payer>('patient');
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [supplier, setSupplier] = useState('');
  const [name, setName] = useState('');
  const [comment, setComment] = useState('');
  // Один ключ на форму: двойной клик или повтор после сбоя не проведёт операцию дважды.
  const key = useRef(crypto.randomUUID());
  const create = useOperationalMutation(api.createFinOperation);

  const chooseCategory = (c: string) => {
    setCategory(c);
    setPayer(payerOf(c));
    // Комиссию банк удерживает из денег, которые ещё не зачислил.
    if (kind === 'expense' && c === FEE_CATEGORY && !accountId) setAccountId(accountOf('transit'));
  };

  const amountKop = parseRub(amount);
  const account = view.accounts.find((a) => a.id === accountId);
  const till = [account, kind === 'transfer' ? view.accounts.find((a) => a.id === toAccountId) : undefined].find((a) => a?.kind === 'till');
  const payables = view.payables.filter((p) => p.checked && p.dueKop > 0);
  const paysSupply = category === MATERIALS_CATEGORY && Boolean(supplyId);
  const prepayment = kind === 'expense' && category === MATERIALS_CATEGORY && !supplyId;

  const askSupplier = kind === 'expense' ? !paysSupply && !NO_SUPPLIER_CATEGORIES.includes(category) : kind === 'income' && payer === 'supplier';
  const newSupplier = supplier === NEW_SUPPLIER;
  // Материалы заказывают у поставщиков из справочника. Арендодатель и лаборатория в нём не нужны: берём тех, кому уже платили.
  const paid = view.operations.filter((o) => o.kind === 'expense' && !o.cancelled && o.counterparty && !NO_SUPPLIER_CATEGORIES.includes(o.category ?? ''));
  const suppliers = category === MATERIALS_CATEGORY ? view.suppliers : [...new Set([...view.suppliers, ...paid.map((o) => o.counterparty!)])].sort((a, b) => a.localeCompare(b, 'ru'));

  const counterparty = askSupplier ? (newSupplier ? name : supplier) : kind === 'income' && payer === 'other' ? name : '';
  const patientId = kind === 'income' && payer === 'patient' ? patient?.id : undefined;
  const ready =
    amountKop > 0 &&
    Boolean(date) &&
    Boolean(accountId) &&
    (kind === 'transfer' ? Boolean(toAccountId) && accountId !== toAccountId : Boolean(category)) &&
    !((prepayment || newSupplier) && !counterparty.trim()) &&
    !(kind === 'income' && payer === 'patient' && !patient) &&
    !(category === 'Прочее' && !comment.trim());

  const submit = () =>
    create.mutate(
      {
        kind,
        date,
        accountId,
        amountKop,
        comment,
        idempotencyKey: key.current,
        ...(kind === 'transfer' ? { toAccountId } : { category, counterparty: patientId ? patient!.name : counterparty, patientId, supplyId: paysSupply ? supplyId : undefined }),
      },
      {
        onSuccess: () => {
          toast.notify('Операция проведена.');
          onDone();
        },
        onError: toast.fail,
      },
    );

  const group = (label: string, kinds: AccountKind[]) => (
    <optgroup label={label}>
      {view.accounts
        .filter((a) => kinds.includes(a.kind))
        .map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      {kinds.includes('till') && DATA_SOURCE === 'demo' && <option disabled>Касса: {KIOSK_REGISTER_NAME} (наличных нет)</option>}
    </optgroup>
  );
  const accountOptions = (
    <>
      <option value="">— выберите —</option>
      {group('Кассы', ['till'])}
      {group('Сейф', ['cash'])}
      {group('Безнал', ['transit', 'bank'])}
    </>
  );

  return (
    <Card accent aria-labelledby="fin-form">
      <h2 id="fin-form">{TITLE[kind]}</h2>
      <div className={s.grid}>
        <TextField label="Дата *" type="date" value={date} min={view.closedThrough ? addDays(view.closedThrough, 1) : view.startDate} max={today} onChange={(e) => setDate(e.target.value)} />
        {kind !== 'transfer' && (
          <SelectField label="Статья *" value={category} onChange={(e) => chooseCategory(e.target.value)}>
            <option value="">— выберите —</option>
            {(kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </SelectField>
        )}
        <SelectField
          label={kind === 'income' ? 'В какую кассу или на счёт *' : 'Из какой кассы или со счёта *'}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          hint={kind !== 'income' && account ? `Сейчас там ${formatKop(account.balanceKop)}` : undefined}
        >
          {accountOptions}
        </SelectField>
        {kind === 'transfer' && (
          <SelectField
            label="В какую кассу или на счёт *"
            value={toAccountId}
            onChange={(e) => setToAccountId(e.target.value)}
            error={accountId && accountId === toAccountId ? 'Выберите разные кассы или счета' : undefined}
          >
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
        <TextField label="Сумма, ₽ *" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {kind === 'income' && (
          <SelectField label="От кого" value={payer} onChange={(e) => setPayer(e.target.value as Payer)}>
            <option value="patient">Пациент</option>
            <option value="supplier">Поставщик</option>
            <option value="other">Другой плательщик</option>
          </SelectField>
        )}
        {kind === 'income' && payer === 'patient' && <PatientField value={patient} onChange={setPatient} />}
        {askSupplier && (
          <SelectField
            label={prepayment ? 'Поставщик *' : 'Поставщик'}
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            hint={prepayment ? 'Предоплата зачтётся в поставку этого поставщика.' : undefined}
          >
            <option value="">— выберите —</option>
            {suppliers.map((x) => (
              <option key={x}>{x}</option>
            ))}
            <option value={NEW_SUPPLIER}>+ Новый поставщик</option>
          </SelectField>
        )}
        {askSupplier && newSupplier && <TextField label="Название поставщика *" value={name} onChange={(e) => setName(e.target.value)} />}
        {kind === 'income' && payer === 'other' && <TextField label="Плательщик" value={name} onChange={(e) => setName(e.target.value)} />}
        <TextField label={category === 'Прочее' ? 'Комментарий *' : 'Комментарий'} value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      {kind === 'income' && payer === 'patient' && (
        <Callout tone="warn">Оплату лечения, долга и аванс принимают в разделе «Касса». Здесь чек не пробивается, долг и аванс пациента не меняются.</Callout>
      )}
      {kind === 'transfer' && account?.kind === 'transit' && (
        <Callout tone="info">Укажите сумму, которую банк зачислил. Удержанную комиссию проведите в «Списаниях» статьёй «{FEE_CATEGORY}».</Callout>
      )}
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

function PatientField({ value, onChange }: { value: { id: string; name: string } | null; onChange: (p: { id: string; name: string } | null) => void }) {
  const [q, setQ] = useState('');
  const found = usePatients(useDebounced(q)).data ?? [];
  if (value)
    return (
      <div className={s.picked}>
        <span>Пациент</span>
        <b>{value.name}</b>
        <Button onClick={() => onChange(null)}>Выбрать другого</Button>
      </div>
    );
  return (
    <div>
      <TextField label="Пациент *" hint="Часть ФИО или телефона" type="search" value={q} onChange={(e) => setQ(e.target.value)} />
      {q.trim() && (
        <ul aria-label="Найденные пациенты" className={s.found}>
          {found.slice(0, 6).map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onChange({ id: p.id, name: p.fullName })}>
                <b>{p.fullName}</b> <span className={s.muted}>{p.phone}</span>
              </button>
            </li>
          ))}
          {found.length === 0 && <li className={s.muted}>Никого не нашли.</li>}
        </ul>
      )}
    </div>
  );
}
