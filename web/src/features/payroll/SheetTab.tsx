import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { fatal } from '../../data/connection';
import type { PayrollRow, PayrollView } from '../../data/contract';
import { useOperationalMutation, usePayroll } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { type AdjustmentKind, ADJUSTMENTS, monthName } from '../../domain/payroll';
import { hoursText, shiftMonth } from '../../domain/roster';
import { formatDate } from '../../domain/time';
import { Badge, Button, Callout, ErrorState, Kpi, Loading, Modal, numClass, SelectField, Table, TextField, useToast } from '../../ui';
import shared from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';
import s from './payroll.module.css';
import { KopField } from './SchemeForm';

const signed = (kop: number) => formatKop(kop).replace('-', '−');
const HINT: Record<AdjustmentKind, string> = {
  bonus: 'Добавится к итогу.',
  deduction: 'Уменьшит итог. Штрафы запрещены: удержать можно только в случаях из ст. 137 ТК РФ.',
  lab: 'Сумма по счетам лаборатории за месяц. Уменьшит выручку, с которой считается процент.',
};

/** ЗП-04…06: расчёт месяца с расшифровкой. После утверждения суммы не меняются. */
export function SheetTab() {
  const { today } = useSession();
  // Зарплату считают за прошедший месяц.
  const [month, setMonth] = useState(shiftMonth(today.slice(0, 7), -1));
  const [openId, setOpenId] = useState<string>();
  const [dialog, setDialog] = useState<'approve' | 'reopen'>();
  const payroll = usePayroll(month);
  const reopen = useOperationalMutation((reason: string) => api.reopenPayroll(month, reason));

  if (payroll.isLoading) return <Loading />;
  if (fatal(payroll.error) || !payroll.data) return <ErrorState error={payroll.error} />;
  const view = payroll.data;
  const approved = view.status === 'approved';
  const current = view.rows.find((r) => r.employeeId === openId);

  return (
    <>
      <div className={shared.toolbar}>
        <SelectField label="Месяц" value={month} onChange={(e) => setMonth(e.target.value)}>
          {view.months.map((m) => (
            <option key={m} value={m}>
              {monthName(m)}
            </option>
          ))}
        </SelectField>
        {approved ? (
          <Badge tone="ok">
            Утверждён {formatDate(view.approvedAt!)}, {view.approvedBy}
          </Badge>
        ) : (
          <Badge tone="warn">{view.partial ? 'Месяц идёт, сумма предварительная' : 'Не утверждён'}</Badge>
        )}
        <div className={shared.toolbarEnd}>
          {approved
            ? view.canReopen && <Button onClick={() => setDialog('reopen')}>Вернуть на доработку</Button>
            : !view.partial && (
                <Button variant="primary" disabled={view.blockers.length > 0} onClick={() => setDialog('approve')}>
                  Утвердить расчёт
                </Button>
              )}
        </div>
      </div>

      {!view.partial && view.blockers.length > 0 && (
        <Callout tone="danger" title="Утвердить пока нельзя">
          <ul className={shared.list}>
            {view.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </Callout>
      )}

      <div className={shared.kpis}>
        <Kpi label="Начислено, до НДФЛ" value={formatKop(view.totalKop)} />
        <Kpi label="Сотрудников" value={view.rows.length} />
      </div>

      <Table caption={`Зарплата: ${monthName(view.month)}`}>
        <thead>
          <tr>
            <th>Сотрудник</th>
            <th>Отработано</th>
            <th>Начислено</th>
            <th className={numClass}>Итого</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={r.employeeId}>
              <td>
                <span className={shared.strong}>{r.name}</span>
                <span className={shared.muted}>
                  {r.positionText}
                  {r.personal && ', личные условия'}
                  {r.dismissedAt && `, уволен ${formatDate(r.dismissedAt)}`}
                </span>
              </td>
              <td>
                {r.workDays} дн.
                <span className={shared.muted}>{hoursText(r.workMin)} ч</span>
              </td>
              <td>
                {r.lines.map((l, i) => (
                  <div key={i}>
                    {l.label}: {signed(l.amountKop)}
                  </div>
                ))}
                {r.adjustments
                  .filter((a) => a.kind !== 'lab')
                  .map((a) => (
                    <div key={a.id}>
                      {ADJUSTMENTS[a.kind]}: {signed(a.kind === 'deduction' ? -a.amountKop : a.amountKop)}
                    </div>
                  ))}
                {r.issues.some((i) => i.level === 'error') ? <Badge tone="danger">Ошибка</Badge> : r.issues.length > 0 && <Badge tone="warn">Проверьте</Badge>}
              </td>
              <td className={`${numClass} ${shared.strong}`}>{signed(r.totalKop)}</td>
              <td>
                <div className={shared.rowActions}>
                  <Button aria-label={`Расшифровка: ${r.name}`} onClick={() => setOpenId(r.employeeId)}>
                    Расшифровка
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>

      {current && <DetailModal view={view} row={current} onClose={() => setOpenId(undefined)} />}
      {dialog === 'approve' && <ApproveModal view={view} onClose={() => setDialog(undefined)} />}
      {dialog === 'reopen' && (
        <ReasonModal
          title={`Вернуть расчёт: ${monthName(month)}?`}
          text="Суммы снова будут считаться по текущим данным и могут измениться. Если зарплату уже выплатили, лучше внести премию или удержание в следующем месяце."
          action="Вернуть на доработку"
          onClose={() => setDialog(undefined)}
          run={(reason) => reopen.mutateAsync(reason)}
        />
      )}
    </>
  );
}

function ApproveModal({ view, onClose }: { view: PayrollView; onClose: () => void }) {
  const toast = useToast();
  const approve = useOperationalMutation(() => api.approvePayroll(view.month, view.totalKop));
  const check = view.rows.filter((r) => r.issues.length > 0);
  return (
    <Modal open title={`Утвердить расчёт: ${monthName(view.month)}`} onClose={onClose}>
      <p>
        Итого {formatKop(view.totalKop)} до НДФЛ, сотрудников: {view.rows.length}. Суммы и табель этого месяца закроются. Долги, оплаченные позже, и возвраты попадут поправкой в следующий месяц.
      </p>
      {check.length > 0 && (
        <Callout tone="warn" title="Проверьте перед утверждением">
          <ul>
            {check.flatMap((r) => r.issues.map((i) => <li key={r.employeeId + i.text}>{`${r.name}: ${i.text}`}</li>))}
          </ul>
        </Callout>
      )}
      <div className={shared.formActions}>
        <Button
          variant="primary"
          disabled={approve.isPending}
          onClick={() =>
            approve.mutate(undefined, {
              onSuccess: () => {
                toast.notify('Расчёт утверждён. Выплату проведите в «Финансах», статья «Зарплата».');
                onClose();
              },
              onError: toast.fail,
            })
          }
        >
          Утвердить
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
      </div>
    </Modal>
  );
}

function DetailModal({ view, row, onClose }: { view: PayrollView; row: PayrollRow; onClose: () => void }) {
  const toast = useToast();
  const remove = useOperationalMutation((id: string) => api.removePayAdjustment(view.month, id));
  const open = view.status === 'open';
  return (
    <Modal open title={`${row.name}: ${monthName(view.month)}`} onClose={onClose}>
      <Table caption="Из чего сложилась сумма">
        <tbody>
          {row.lines.map((l, i) => (
            <tr key={i}>
              <td>
                {l.label}
                <span className={shared.muted}>{l.detail}</span>
              </td>
              <td className={numClass}>{signed(l.amountKop)}</td>
            </tr>
          ))}
          {row.adjustments.map((a) => (
            <tr key={a.id}>
              <td>
                {ADJUSTMENTS[a.kind]}
                <span className={shared.muted}>
                  {a.comment} ({a.who})
                </span>
                {open && (
                  <Button variant="ghost" disabled={remove.isPending} aria-label={`Убрать: ${ADJUSTMENTS[a.kind]}, ${a.comment}`} onClick={() => remove.mutate(a.id, { onError: toast.fail })}>
                    Убрать
                  </Button>
                )}
              </td>
              <td className={numClass}>{a.kind === 'lab' ? <span className={shared.muted}>{formatKop(a.amountKop)}, учтены в проценте</span> : signed(a.kind === 'deduction' ? -a.amountKop : a.amountKop)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className={s.total}>
            <td>Итого до НДФЛ</td>
            <td className={numClass}>{signed(row.totalKop)}</td>
          </tr>
        </tfoot>
      </Table>
      {row.issues.map((i) => (
        <Callout key={i.text} tone={i.level === 'error' ? 'danger' : 'warn'}>
          {i.text}
        </Callout>
      ))}
      {open && <AdjustmentForm key={row.adjustments.length} view={view} row={row} />}
      <div className={shared.formActions}>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}

function AdjustmentForm({ view, row }: { view: PayrollView; row: PayrollRow }) {
  const toast = useToast();
  const usesLab = row.scheme?.rules.some((r) => r.kind === 'percent' && r.minusLab) ?? false;
  const [kind, setKind] = useState<AdjustmentKind>(usesLab ? 'lab' : 'bonus');
  const [amountKop, setAmount] = useState(0);
  const [comment, setComment] = useState('');
  const add = useOperationalMutation(api.addPayAdjustment);
  return (
    <fieldset className={s.rule}>
      <legend>Внести сумму вручную</legend>
      <SelectField label="Что" value={kind} onChange={(e) => setKind(e.target.value as AdjustmentKind)} hint={HINT[kind]}>
        {(Object.keys(ADJUSTMENTS) as AdjustmentKind[])
          .filter((k) => k !== 'lab' || usesLab)
          .map((k) => (
            <option key={k} value={k}>
              {ADJUSTMENTS[k]}
            </option>
          ))}
      </SelectField>
      <KopField label="Сумма, ₽ *" kop={amountKop} onKop={setAmount} />
      <TextField label="Основание *" value={comment} onChange={(e) => setComment(e.target.value)} />
      <Button
        disabled={amountKop === 0 || !comment.trim() || add.isPending}
        onClick={() => add.mutate({ month: view.month, employeeId: row.employeeId, kind, amountKop, comment }, { onSuccess: () => toast.notify('Сумма внесена, расчёт обновлён.'), onError: toast.fail })}
      >
        Внести
      </Button>
    </fieldset>
  );
}
