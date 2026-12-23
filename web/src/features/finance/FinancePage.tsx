import { useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { FinanceView } from '../../data/contract';
import { useFinance, useOperationalMutation } from '../../data/queries';
import { periodTotals, type FinKind, type FinOperation } from '../../domain/finance';
import { formatKop } from '../../domain/money';
import { formatDate, monthStart } from '../../domain/time';
import { Badge, Button, Callout, Card, Empty, ErrorState, Kpi, Loading, numClass, PageHeader, TabPanel, Table, Tabs, TextField } from '../../ui';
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
  const [form, setForm] = useState<{ supplyId?: string } | null>(paySupplyId ? { supplyId: paySupplyId } : null);

  if (finance.isLoading) return <Loading />;
  if (finance.error || !finance.data) return <ErrorState error={finance.error} />;
  const view = finance.data;
  const inPeriod = view.operations.filter((o) => o.date >= from && o.date <= to);
  const totals = periodTotals(inPeriod);
  const rows = inPeriod.filter((o) => o.kind === KIND[tab]);
  const total = rows.filter((o) => !o.cancelled).reduce((n, o) => n + o.amountKop, 0);

  return (
    <>
      <PageHeader title="Финансы" />
      <section aria-label="Остатки на счетах сейчас" className={s.kpis}>
        {view.accounts.map((a) => (
          <Kpi key={a.id} label={a.name} value={formatKop(a.balanceKop)} />
        ))}
        <Kpi label="Всего денег" value={formatKop(view.accounts.reduce((n, a) => n + a.balanceKop, 0))} />
      </section>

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
            <TextField label="С" type="date" value={from} min={view.startDate} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
            <TextField label="По" type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} />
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
            <span className={s.muted}>Перемещение между своими счетами не считается ни доходом, ни расходом. Комиссия банка попадает в «Списания» сама.</span>
          )}

          {rows.length === 0 ? <Empty>За этот период операций нет.</Empty> : <Operations rows={rows} view={view} />}
        </div>
      </TabPanel>
    </>
  );
}

function Payables({ view, onPay }: { view: FinanceView; onPay: (supplyId: string) => void }) {
  const navigate = useNavigate();
  if (view.payables.length === 0) return null;
  return (
    <Card aria-labelledby="payables-title">
      <h2 id="payables-title">Поставки к оплате</h2>
      <Table caption="Неоплаченные поставки материалов">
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
          {view.payables.map((p) => (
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
                    <Button onClick={() => onPay(p.supplyId)}>Оплатить</Button>
                  ) : (
                    <Button onClick={() => navigate('/materials/supplies')}>Сверить цены</Button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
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
            <th>{transfer ? 'Откуда и куда' : 'Счёт'}</th>
            <th>Подробности</th>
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
              <td>{transfer ? `${account(o.accountId)} → ${account(o.toAccountId)}` : account(o.accountId)}</td>
              <td>
                {o.counterparty && <div>{o.counterparty}</div>}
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
                {!o.auto && !o.cancelled && !o.transferId && (
                  <div className={s.rowActions}>
                    <Button variant="ghost" onClick={() => setCancelling(o)} aria-label={`Отменить операцию ${o.number}`}>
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
        <Callout tone="neutral">Оплаты пациентов приходят из кассы сами, по дням и счетам. Исправить их можно только возвратом или чеком коррекции в кассе.</Callout>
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
