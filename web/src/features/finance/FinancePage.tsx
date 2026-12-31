import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import type { FinanceView } from '../../data/contract';
import { useFinance, useOperationalMutation } from '../../data/queries';
import { flowByMoney, isCash, periodTotals, registerNames, registersOf, type FinKind, type FinOperation } from '../../domain/finance';
import { formatKop } from '../../domain/money';
import { addDays, formatDate, monthStart } from '../../domain/time';
import { Badge, Button, Callout, Card, Empty, ErrorState, Kpi, Loading, Modal, numClass, PageHeader, SelectField, TabPanel, Table, Tabs, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';
import { OperationForm } from './OperationForm';

type Tab = 'income' | 'expenses' | 'transfers';
const KIND: Record<Tab, FinKind> = { income: 'income', expenses: 'expense', transfers: 'transfer' };
const ADD: Record<Tab, string> = { income: '+ Поступление', expenses: '+ Списание', transfers: '+ Перемещение' };

/** ФИН: деньги клиники. Весь раздел закрыт правом finance.manage (только управляющая). */
export function FinancePage() {
  const finance = useFinance();
  const params = useParams();
  const navigate = useNavigate();
  const { today } = useSession();
  // Из «Материалов» можно прийти сразу с выбранной поставкой.
  const paySupplyId = (useLocation().state as { paySupplyId?: string } | null)?.paySupplyId;
  const tab: Tab = params.tab && params.tab in KIND ? (params.tab as Tab) : 'income';
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [register, setRegister] = useState('');
  const [period, setPeriod] = useState<'close' | 'reopen' | null>(null);
  const reopen = useOperationalMutation(api.reopenPeriod);
  const [form, setForm] = useState<{ supplyId?: string } | null>(paySupplyId ? { supplyId: paySupplyId } : null);

  if (finance.isLoading) return <Loading />;
  if (fatal(finance.error) || !finance.data) return <ErrorState error={finance.error} />;
  const view = finance.data;
  const inPeriod = view.operations.filter((o) => o.date >= from && o.date <= to && (!register || registersOf(o, view.accounts).includes(register)));
  const flow = flowByMoney(inPeriod, view.accounts);
  const cashAccounts = view.accounts.filter((a) => isCash(a.kind));
  const totals = periodTotals(inPeriod);
  const rows = inPeriod.filter((o) => o.kind === KIND[tab]);
  const total = rows.filter((o) => !o.cancelled).reduce((n, o) => n + o.amountKop, 0);

  return (
    <>
      <PageHeader
        title="Финансы"
        meta={view.closedThrough && <Badge tone="info">Период закрыт по {formatDate(view.closedThrough)}</Badge>}
        actions={
          <>
            {view.closedThrough && (
              <Button variant="ghost" onClick={() => setPeriod('reopen')}>
                Открыть период
              </Button>
            )}
            <Button onClick={() => setPeriod('close')}>Закрыть период</Button>
          </>
        }
      />
      {period === 'close' && <ClosePeriodModal view={view} onClose={() => setPeriod(null)} />}
      {period === 'reopen' && (
        <ReasonModal
          title="Открыть закрытый период?"
          text="Операции за эти дни снова можно будет добавить и отменить. Уже показанные кому-то итоги могут измениться."
          action="Открыть период"
          onClose={() => setPeriod(null)}
          run={(reason) => reopen.mutateAsync(reason)}
        />
      )}
      <section aria-label="Наличные сейчас" className={s.kpis}>
        {cashAccounts.map((a) => (
          <Kpi key={a.id} label={a.name} value={formatKop(a.balanceKop)} />
        ))}
        <Kpi label="Всего наличных сейчас" value={formatKop(cashAccounts.reduce((n, a) => n + a.balanceKop, 0))} />
      </section>

      <Card aria-labelledby="flow-title">
        <h2 id="flow-title">Поступления и списания</h2>
        <div className={s.toolbar}>
          <TextField label="С" type="date" value={from} min={view.startDate} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
          <TextField label="По" type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} />
          <SelectField label="Касса" value={register} onChange={(e) => setRegister(e.target.value)}>
            <option value="">Вся клиника</option>
            {registerNames(view.operations, view.accounts).map((n) => (
              <option key={n}>{n}</option>
            ))}
          </SelectField>
        </div>
        <Table caption="Поступления и списания: наличные и безнал">
          <thead>
            <tr>
              <th>Деньги</th>
              <th className={numClass}>Поступило</th>
              <th className={numClass}>Списано</th>
              <th className={numClass}>Разница</th>
            </tr>
          </thead>
          <tbody>
            <FlowRow label="Наличные" {...flow.cash} />
            <FlowRow label="Безнал (карты, СБП, расчётный счёт)" {...flow.cashless} />
          </tbody>
          <tfoot>
            <FlowRow label="Итого" incomeKop={flow.cash.incomeKop + flow.cashless.incomeKop} expenseKop={flow.cash.expenseKop + flow.cashless.expenseKop} />
          </tfoot>
        </Table>
        <span className={s.muted}>Перемещения между своими кассами и счетами сюда не входят.</span>
      </Card>

      <Tabs
        label="Операции"
        idPrefix="fin"
        value={tab}
        onChange={(t) => {
          setForm(null);
          navigate(`/finance/${t}`, { replace: true });
        }}
        tabs={[
          { value: 'income', label: 'Поступления' },
          { value: 'expenses', label: 'Списания' },
          { value: 'transfers', label: 'Перемещения' },
        ]}
      />
      <TabPanel idPrefix="fin" value={tab}>
        <div className={s.panel}>
          <div className={s.toolbar}>
            <div className={s.toolbarEnd}>
              <Button variant="primary" onClick={() => setForm({})} disabled={form !== null}>
                {ADD[tab]}
              </Button>
            </div>
          </div>

          {form && <OperationForm key={`${tab}-${form.supplyId ?? ''}`} kind={KIND[tab]} view={view} supplyId={form.supplyId} onDone={() => setForm(null)} />}

          <div className={s.kpis}>
            {tab === 'income' && (
              <>
                <Kpi label="От пациентов за период" value={formatKop(totals.patientsKop)} tone="ok" />
                <Kpi label="Прочие поступления" value={formatKop(totals.incomeKop - totals.patientsKop)} />
              </>
            )}
            {tab === 'expenses' && <Kpi label="Списано за период" value={formatKop(totals.expenseKop)} />}
            {tab === 'transfers' && <Kpi label="Перемещено за период" value={formatKop(total)} />}
          </div>

          {tab === 'expenses' && <Payables view={view} onPay={(supplyId) => setForm({ supplyId })} />}
          {tab === 'transfers' && (
            <span className={s.muted}>Перемещение между своими счетами не считается ни доходом, ни расходом. Комиссию банка проводят отдельно в «Списаниях».</span>
          )}

          {rows.length === 0 ? <Empty>За этот период операций нет.</Empty> : <Operations rows={rows} view={view} />}
        </div>
      </TabPanel>
    </>
  );
}

function FlowRow({ label, incomeKop, expenseKop }: { label: string; incomeKop: number; expenseKop: number }) {
  return (
    <tr>
      <td>{label}</td>
      <td className={numClass}>{formatKop(incomeKop)}</td>
      <td className={numClass}>{formatKop(expenseKop)}</td>
      <td className={numClass}>
        <b>{formatKop(incomeKop - expenseKop)}</b>
      </td>
    </tr>
  );
}

function ClosePeriodModal({ view, onClose }: { view: FinanceView; onClose: () => void }) {
  const toast = useToast();
  const { today } = useSession();
  const [through, setThrough] = useState(addDays(today, -1));
  const close = useOperationalMutation(api.closePeriod);
  return (
    <Modal open title="Закрыть период" onClose={onClose}>
      <p>Операции по выбранную дату включительно нельзя будет добавить или отменить. Ошибку исправляют текущей датой.</p>
      <TextField label="Закрыть по *" type="date" value={through} min={view.startDate} max={addDays(today, -1)} onChange={(e) => setThrough(e.target.value)} />
      <div className={s.formActions}>
        <Button
          variant="primary"
          disabled={!through || close.isPending}
          onClick={() =>
            close.mutate(through, {
              onSuccess: () => {
                toast.notify(`Период закрыт по ${formatDate(through)}.`);
                onClose();
              },
              onError: toast.fail,
            })
          }
        >
          Закрыть период
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
      </div>
    </Modal>
  );
}

function Payables({ view, onPay }: { view: FinanceView; onPay: (supplyId: string) => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const offset = useOperationalMutation(api.offsetPrepayment);
  const due = view.payables.filter((p) => p.dueKop > 0);
  const prepaid = (supplier: string) => view.prepayments.find((x) => x.supplier === supplier)?.leftKop ?? 0;
  if (due.length === 0 && view.prepayments.length === 0) return null;
  return (
    <Card aria-labelledby="payables-title">
      <h2 id="payables-title">Поставки к оплате</h2>
      {view.prepayments.map((x) => (
        <Callout key={x.supplier} tone="info">
          Незачтённая предоплата: {x.supplier}, {formatKop(x.leftKop)}. Зачтите её, когда придёт и будет сверена поставка.
        </Callout>
      ))}
      {due.length === 0 && <span className={s.muted}>Все поставки оплачены.</span>}
      {due.length > 0 && <Table caption="Неоплаченные поставки материалов">
        <thead>
          <tr>
            <th>Поставщик</th>
            <th>Накладная</th>
            <th className={numClass}>Сумма</th>
            <th className={numClass}>Осталось оплатить</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {due.map((p) => (
            <tr key={p.supplyId}>
              <td>{p.supplier}</td>
              <td>
                № {p.invoiceNo} от {formatDate(p.date)}
              </td>
              <td className={numClass}>{formatKop(p.totalKop)}</td>
              <td className={numClass}>{formatKop(p.dueKop)}</td>
              <td>
                <div className={s.rowActions}>
                  {p.checked ? (
                    <>
                      {prepaid(p.supplier) > 0 && (
                        <Button
                          disabled={offset.isPending}
                          onClick={() => offset.mutate(p.supplyId, { onSuccess: () => toast.notify('Предоплата зачтена.'), onError: toast.fail })}
                        >
                          Зачесть предоплату {formatKop(Math.min(prepaid(p.supplier), p.dueKop))}
                        </Button>
                      )}
                      <Button onClick={() => onPay(p.supplyId)}>Оплатить</Button>
                    </>
                  ) : (
                    <Button onClick={() => navigate('/materials/supplies')}>Сверить цены</Button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>}
    </Card>
  );
}

function Operations({ rows, view }: { rows: FinOperation[]; view: FinanceView }) {
  const [cancelling, setCancelling] = useState<FinOperation | null>(null);
  const cancel = useOperationalMutation((a: { id: string; reason: string }) => api.cancelFinOperation(a.id, a.reason));
  const account = (id?: string) => view.accounts.find((a) => a.id === id)?.name ?? '—';
  const transfer = rows[0]?.kind === 'transfer';
  return (
    <>
      <Table caption="Операции за период">
        <thead>
          <tr>
            <th>Дата</th>
            {!transfer && <th>Статья</th>}
            <th>{transfer ? 'Откуда и куда' : 'Касса или счёт'}</th>
            {!transfer && <th>Деньги</th>}
            <th>{transfer ? 'Подробности' : rows[0]?.kind === 'income' ? 'От кого и подробности' : 'Поставщик и подробности'}</th>
            <th className={numClass}>Сумма</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => (
            <tr key={o.id} className={o.cancelled ? s.cancelled : undefined}>
              <td>
                {formatDate(o.date)}
                <span className={s.muted}>{o.number}</span>
              </td>
              {!transfer && <td>{o.category}</td>}
              <td>{transfer ? `${account(o.accountId)} → ${account(o.toAccountId)}` : o.registerName ? `Касса: ${o.registerName}` : account(o.accountId)}</td>
              {!transfer && <td>{isCash(view.accounts.find((a) => a.id === o.accountId)?.kind ?? 'bank') ? 'Наличные' : 'Безнал'}</td>}
              <td>
                {o.counterparty && <div>{o.patientId ? <Link to={`/patients/${o.patientId}`}>{o.counterparty}</Link> : o.counterparty}</div>}
                {o.comment && <div>{o.comment}</div>}
                {o.auto ? <Badge tone="info">Из кассы</Badge> : <span className={s.muted}>Внёс(ла): {o.createdBy}</span>}
                {o.cancelled && (
                  <span className={s.muted}>
                    Отменено: {o.cancelled.reason} ({o.cancelled.by})
                  </span>
                )}
              </td>
              <td className={`${numClass} ${s.strike}`}>{formatKop(o.amountKop)}</td>
              <td>
                {!o.auto && !o.cancelled && !o.transferId && !(view.closedThrough && o.date <= view.closedThrough) && (
                  <div className={s.rowActions}>
                    <Button variant="danger" onClick={() => setCancelling(o)} aria-label={`Отменить операцию ${o.number}`}>
                      Отменить
                    </Button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      {rows.some((o) => o.auto) && (
        <Callout tone="neutral">Оплаты пациентов приходят из кассы сами, по дням и кассам. Исправить их можно только возвратом или чеком коррекции в кассе.</Callout>
      )}
      {cancelling && (
        <ReasonModal
          title={`Отменить операцию ${cancelling.number}?`}
          text={`${formatKop(cancelling.amountKop)}. Операция останется в списке с пометкой «Отменено», остатки счетов пересчитаются.`}
          action="Отменить операцию"
          onClose={() => setCancelling(null)}
          run={(reason) => cancel.mutateAsync({ id: cancelling.id, reason })}
        />
      )}
    </>
  );
}
