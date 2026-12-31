import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { fatal } from '../../data/connection';
import type { PayrollRow, PayrollView } from '../../data/contract';
import { useOperationalMutation, usePayroll } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { type AdjustmentKind, ADJUSTMENTS, monthName, PAY_STEPS } from '../../domain/payroll';
import { hoursText, shiftMonth } from '../../domain/roster';
import { formatDate } from '../../domain/time';
import { Badge, Button, Callout, ErrorState, Kpi, Loading, Modal, numClass, SelectField, Table, TextField, useToast } from '../../ui';
import shared from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';
import { saveFile } from '../shared/saveFile';
import s from './payroll.module.css';
import { KopField } from './SchemeForm';

const signed = (kop: number) => formatKop(kop).replace('-', '−');
const HINT: Record<AdjustmentKind, string> = {
  bonus: 'Добавится к итогу.',
  deduction: 'Уменьшит итог. Штрафы запрещены: удержать можно только в случаях из ст. 137 ТК РФ.',
  lab: 'Сумма по счетам лаборатории за месяц. Уменьшит выручку, с которой считается процент.',
};

/** ЗП-04…06: расчёт месяца с расшифровкой и проверкой тремя людьми. После отправки на проверку суммы не меняются. */
export function SheetTab() {
  const { today } = useSession();
  // Зарплату считают за прошедший месяц.
  const [month, setMonth] = useState(shiftMonth(today.slice(0, 7), -1));
  const [openId, setOpenId] = useState<string>();
  const [dialog, setDialog] = useState<'sign' | 'return'>();
  const payroll = usePayroll(month);
  const toast = useToast();
  const download = useOperationalMutation(() => api.exportPayroll(month));
  const giveBack = useOperationalMutation((reason: string) => api.returnPayroll(month, reason));

  if (payroll.isLoading) return <Loading />;
  if (fatal(payroll.error) || !payroll.data) return <ErrorState error={payroll.error} />;
  const view = payroll.data;
  const next = PAY_STEPS.find((x) => x.key === view.next);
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
        {view.status === 'approved' ? <Badge tone="ok">Утверждён</Badge> : <Badge tone="warn">{view.partial ? 'Месяц идёт, сумма предварительная' : view.status === 'review' ? 'На проверке, суммы закрыты' : 'Не отправлен на проверку'}</Badge>}
        <div className={shared.toolbarEnd}>
          <Button disabled={download.isPending} onClick={() => download.mutate(undefined, { onSuccess: ({ file, fileName }) => saveFile(file, fileName), onError: toast.fail })}>
            Скачать Excel
          </Button>
          {view.canReturn && <Button onClick={() => setDialog('return')}>Вернуть на доработку</Button>}
          {view.canSign && !view.partial && (
            <Button variant="primary" disabled={view.blockers.length > 0} onClick={() => setDialog('sign')}>
              {next?.action}
            </Button>
          )}
        </div>
      </div>

      {!view.partial && <Steps view={view} />}
      {view.returned && (
        <Callout tone="warn" title={`Вернули на доработку: ${view.returned.by}, ${formatDate(view.returned.at)}`}>
          {view.returned.reason}
        </Callout>
      )}
      {view.samePerson && <Callout tone="warn">Вы уже подтвердили этот расчёт. Следующую проверку должен сделать другой человек.</Callout>}
      {!view.partial && view.blockers.length > 0 && (
        <Callout tone="danger" title="Отправить на проверку пока нельзя">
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
      {dialog === 'sign' && <SignModal view={view} onClose={() => setDialog(undefined)} />}
      {dialog === 'return' && (
        <ReasonModal
          title={`Вернуть расчёт: ${monthName(month)}?`}
          text={`Все подтверждения снимутся, и проверка начнётся с управляющего. Суммы снова будут считаться по текущим данным.${view.status === 'approved' ? ' Если зарплату уже выплатили, лучше внести премию или удержание в следующем месяце.' : ''}`}
          action="Вернуть на доработку"
          onClose={() => setDialog(undefined)}
          run={(reason) => giveBack.mutateAsync(reason)}
        />
      )}
    </>
  );
}

/** Кто уже подтвердил расчёт и чья сейчас очередь. */
function Steps({ view }: { view: PayrollView }) {
  return (
    <ol className={s.steps} aria-label="Проверка расчёта">
      {PAY_STEPS.map(({ key, label, checks }) => {
        const step = view.steps.find((x) => x.key === key);
        const current = view.next === key;
        return (
          <li key={key} className={current ? s.current : undefined} aria-current={current ? 'step' : undefined}>
            <span className={shared.strong}>{label}</span>
            {step?.by ? (
              <Badge tone="ok">
                Подтверждено: {step.by}, {formatDate(step.at!)}
              </Badge>
            ) : (
              <Badge tone={current ? 'warn' : 'neutral'}>{current ? 'Сейчас проверяет' : 'Ждёт очереди'}</Badge>
            )}
            <span className={shared.muted}>{checks}</span>
          </li>
        );
      })}
    </ol>
  );
}

function SignModal({ view, onClose }: { view: PayrollView; onClose: () => void }) {
  const toast = useToast();
  const sign = useOperationalMutation(() => api.signPayroll(view.month, view.totalKop));
  const check = view.rows.filter((r) => r.issues.length > 0);
  const n = PAY_STEPS.findIndex((x) => x.key === view.next);
  const step = PAY_STEPS[n];
  const after = PAY_STEPS[n + 1];
  if (!step) return null;
  return (
    <Modal open title={`${step.action}: ${monthName(view.month)}`} onClose={onClose}>
      <p>
        Итого {formatKop(view.totalKop)} до НДФЛ, сотрудников: {view.rows.length}. {after ? `Дальше проверяет ${after.label.toLowerCase()}.` : 'Это последняя подпись, после неё можно платить.'}
      </p>
      <p>Проверьте: {step.checks.charAt(0).toLowerCase() + step.checks.slice(1)}</p>
      {n === 0 && <p>Суммы, схемы и табель этого месяца закроются. Долги, оплаченные позже, и возвраты попадут поправкой в следующий месяц.</p>}
      {check.length > 0 && (
        <Callout tone="warn" title="Обратите внимание">
          <ul>
            {check.flatMap((r) => r.issues.map((i) => <li key={r.employeeId + i.text}>{`${r.name}: ${i.text}`}</li>))}
          </ul>
        </Callout>
      )}
      <div className={shared.formActions}>
        <Button
          variant="primary"
          disabled={sign.isPending}
          onClick={() =>
            sign.mutate(undefined, {
              onSuccess: () => {
                toast.notify(after ? `Готово. Теперь расчёт проверяет ${after.label.toLowerCase()}.` : 'Расчёт утверждён. Выплату управляющий проводит в «Финансах», статья «Зарплата».');
                onClose();
              },
              onError: toast.fail,
            })
          }
        >
          {step.action}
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
  const { can } = useSession();
  const open = view.status === 'open' && can('payroll.manage');
  return (
    <Modal open title={`${row.name}: ${monthName(view.month)}`} onClose={onClose}>
      <Table caption="Из чего сложилась сумма">
        <tbody>
          {row.lines.map((l, i) => (
            <tr key={i}>
              <td>
                {l.label}
                <span className={shared.muted}>{l.detail}</span>
                {l.notes?.map((n) => (
                  <span key={n} className={shared.muted}>
                    {n}
                  </span>
                ))}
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
