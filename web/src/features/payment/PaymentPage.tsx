import { useState } from 'react';
import { useParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import type { PaymentContext } from '../../data/contract';
import { useDirectory, useOperationalMutation, usePaymentContext } from '../../data/queries';
import { discountOf, planPayment, type Tender } from '../../domain/fiscal';
import { formatKop, parseRub } from '../../domain/money';
import { hhmm } from '../../domain/time';
import type { DiscountPreset, PaymentMethod, Receipt } from '../../domain/types';
import {
  Badge,
  Button,
  Callout,
  Card,
  ErrorState,
  LinkButton,
  Loading,
  Modal,
  numClass,
  PageHeader,
  Segmented,
  SelectField,
  TabPanel,
  Table,
  Tabs,
  TextField,
  useToast,
} from '../../ui';
import { AdvanceForm } from './AdvanceForm';
import { CashReceived, isCashShort, METHOD_LABEL, MethodPicker, ReceiptList, useMoneyOperation, useShift } from './MoneyOperation';
import s from './payment.module.css';
import { RefundForm } from './RefundForm';

type Method = 'cash' | 'card' | 'mixed' | 'advance';
type Tab = 'visit' | 'advance' | 'refund';

export function PaymentPage() {
  const { appointmentId = '' } = useParams();
  const ctx = usePaymentContext(appointmentId);
  const [tab, setTab] = useState<Tab>('visit');
  /** Живёт здесь, а не в форме: внесение аванса на соседней вкладке не должно сбросить скидку. */
  const [discountId, setDiscountId] = useState('');
  const { can } = useSession();

  if (ctx.isLoading) return <Loading />;
  if (fatal(ctx.error) || !ctx.data) return <ErrorState error={ctx.error} />;
  const a = ctx.data.appointment;

  return (
    <>
      <PageHeader
        back={a.status === 'in_chair' ? { to: `/visits/${a.id}`, label: 'Приём' } : { to: '/cashbox', label: 'К оплате' }}
        title={`Оплата: ${a.patientShortName}`}
        meta={
          <>
            {a.hasMedicalAlert && <Badge tone="danger">Есть медпредупреждение</Badge>}
            <span className={s.muted}>
              Визит {hhmm(a.start)} · {ctx.data.doctorName}
              {a.closedAt && ` · приём закрыт в ${hhmm(a.closedAt)}`}
            </span>
          </>
        }
      />
      <Tabs
        label="Тип операции"
        idPrefix="pay"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'visit', label: 'Оплата визита' },
          { value: 'advance', label: 'Аванс' },
          ...(can('refund.create') ? [{ value: 'refund' as const, label: 'Возврат' }] : []),
        ]}
      />
      <TabPanel idPrefix="pay" value={tab}>
        {tab === 'visit' && <VisitPayment ctx={ctx.data} discountId={discountId} setDiscountId={setDiscountId} />}
        {tab === 'advance' && <AdvanceForm patientId={a.patientId} advanceKop={ctx.data.advanceKop} />}
        {tab === 'refund' && <RefundForm patientId={a.patientId} />}
      </TabPanel>
    </>
  );
}

function VisitPayment({ ctx, discountId, setDiscountId }: { ctx: PaymentContext; discountId: string; setDiscountId: (id: string) => void }) {
  const toast = useToast();
  const { shift, ready: shiftOpen, fiscalOnline, notice: shiftNotice, register } = useShift();
  const visit = ctx.appointment;
  const inVisit = visit.status === 'in_chair';
  const [method, setMethod] = useState<Method>(ctx.advanceKop > 0 ? 'advance' : ctx.cashWanted ? 'cash' : 'card');
  /** Чем доплатить, если аванса не хватило. */
  const [rest, setRest] = useState<PaymentMethod>(ctx.cashWanted ? 'cash' : 'card');
  const [cardIn, setCardIn] = useState('');
  const [received, setReceived] = useState('');
  const [discountOpen, setDiscountOpen] = useState(false);
  const [result, setResult] = useState<Receipt[] | null>(null);
  const [eReceipt, setEReceipt] = useState<'none' | 'sms' | 'email'>('none');

  const presets = (useDirectory().data?.discountPresets ?? []).filter((d) => d.active);
  const request = ctx.discountRequest;
  const approved = request?.status === 'approved' ? request : undefined;
  const preset = presets.find((d) => d.id === discountId);
  const discount = preset ?? (approved?.id === discountId ? approved : undefined);
  // Старого долга здесь нет: его принимают в карточке пациента.
  const visitLines = ctx.lines.filter((l) => l.today);
  const cuts = discount ? discountOf(visitLines.map((l) => l.dueKop), discount.percent, preset?.maxKop) : [];
  const cutKop = cuts.reduce((n, x) => n + x, 0);
  const lines = visitLines.map((l, i) => ({ ...l, dueKop: l.dueKop - (cuts[i] ?? 0) }));
  const dueKop = lines.reduce((n, l) => n + l.dueKop, 0);

  const advance = method === 'advance' ? Math.min(ctx.advanceKop, dueKop) : 0;
  const noAdvance = method === 'advance' && advance === 0;
  const restKop = dueKop - advance;
  const mixedCard = parseRub(cardIn);
  const mixedWrong = method === 'mixed' && (mixedCard <= 0 || mixedCard >= dueKop);
  const tenders = (
    method === 'mixed'
      ? [
          { kind: 'card', amountKop: Math.min(mixedCard, dueKop) },
          { kind: 'cash', amountKop: Math.max(0, dueKop - mixedCard) },
        ]
      : method === 'advance'
        ? [
            { kind: 'advance', amountKop: advance },
            { kind: rest, amountKop: restKop },
          ]
        : [{ kind: method, amountKop: dueKop }]
  ).filter((t) => t.amountKop > 0) as Tender[];

  const plan = planPayment(
    lines.map((l) => ({ id: l.renderedServiceId, name: l.name, dueKop: l.dueKop, today: true })),
    tenders,
  );
  const sumOf = (kind: Tender['kind']) => tenders.filter((t) => t.kind === kind).reduce((n, t) => n + t.amountKop, 0);
  const cashDue = noAdvance ? 0 : sumOf('cash');
  const cardKop = noAdvance ? 0 : sumOf('card');
  const attrById = new Map(plan.receipts.flatMap((r) => r.lines).map((l) => [l.id, l.attribute]));

  const pay = useMoneyOperation(api.pay, setResult);
  const blocked = !shiftOpen || dueKop === 0 || mixedWrong || noAdvance || (cashDue > 0 && isCashShort(cashDue, received));

  if (result) {
    return (
      <Card accent>
        <h2>Оплата проведена</h2>
        <ReceiptList receipts={result} />
        {inVisit && <span>Услуги приёма заблокированы. Осталось дополнить дневник и закрыть приём.</span>}
        <div className={s.row}>
          <LinkButton to={inVisit ? `/visits/${visit.id}` : '/schedule'} variant="primary">
            {inVisit ? 'Вернуться в приём' : 'К расписанию'}
          </LinkButton>
          <Button onClick={() => toast.notify('Акт оказанных услуг уйдёт на печать после подключения шаблонов (ДОК-01).')}>Печать акта</Button>
        </div>
      </Card>
    );
  }

  // После потерянного ответа остаёмся на экране: надо забрать чек уже проведённой оплаты.
  if (visitLines.length === 0 && !pay.busy)
    return (
      <Card accent>
        <h2>По этому визиту платить нечего</h2>
        <span className={s.muted}>Чеки пациента лежат в карточке, на вкладке «Оплаты».</span>
        <div className={s.row}>
          <LinkButton to={inVisit ? `/visits/${visit.id}` : `/patients/${visit.patientId}?tab=payments`} variant="primary">
            {inVisit ? 'Вернуться в приём' : 'Открыть карточку'}
          </LinkButton>
        </div>
      </Card>
    );

  return (
    <div className={s.layout}>
      <div className={s.main}>
        <Card aria-labelledby="what-title">
          <h2 id="what-title">Что оплачиваем</h2>
          <Table caption="Позиции к оплате">
            <thead>
              <tr>
                <th>Зуб</th>
                <th>Услуга</th>
                <th>Признак расчёта (ставит система)</th>
                <th className={numClass}>Сумма</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.renderedServiceId}>
                  <td>{l.tooth ?? '—'}</td>
                  <td>
                    {l.name}
                    <span className={s.muted}>{l.sourceNote}</span>
                  </td>
                  <td>
                    <Badge tone="ok">{attrById.get(l.renderedServiceId)}</Badge>
                  </td>
                  <td className={numClass}>{formatKop(l.dueKop)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>
                  <b>К оплате</b>
                  {discount && (
                    <span className={s.muted}>
                      Скидка {discount.percent} %: {formatKop(cutKop)}
                    </span>
                  )}
                </td>
                <td className={numClass}>
                  <b>{formatKop(dueKop)}</b>
                </td>
              </tr>
            </tfoot>
          </Table>
          <div className={s.row}>
            <Button variant="ghost" onClick={() => setDiscountOpen(true)}>
              {discount ? 'Изменить скидку' : 'Скидка…'}
            </Button>
            {!discount && request?.status === 'pending' && <Badge tone="info">Разовая скидка {request.percent} %: ждёт управляющую</Badge>}
            {!discount && approved && <Badge tone="ok">Скидка {approved.percent} % согласована, ещё не применена</Badge>}
            {!discount && request?.status === 'declined' && <Badge tone="warn">Скидка {request.percent} % отклонена</Badge>}
          </div>
          <Modal open={discountOpen} title="Скидка на визит" onClose={() => setDiscountOpen(false)}>
            <DiscountForm ctx={ctx} presets={presets} value={discountId} onChange={setDiscountId} onClose={() => setDiscountOpen(false)} />
          </Modal>
        </Card>

        <Card aria-labelledby="method-title">
          <h2 id="method-title">Способ оплаты</h2>
          <Segmented
            legend="Способ оплаты"
            hideLegend
            value={method}
            onChange={setMethod}
            options={[
              { value: 'cash', label: 'Наличные' },
              { value: 'card', label: 'Карта' },
              { value: 'mixed', label: 'Карта + наличные' },
              { value: 'advance', label: 'Списание с аванса' },
            ]}
          />
          {noAdvance && <Callout tone="warn">На счёте пациента нет аванса. Внесите его на вкладке «Аванс» или выберите другой способ.</Callout>}
          {method === 'advance' && advance > 0 && (
            <>
              <span>
                На счёте {formatKop(ctx.advanceKop)}, спишем <b>{formatKop(advance)}</b>, на счёте останется {formatKop(ctx.advanceKop - advance)}.
              </span>
              {restKop > 0 && <MethodPicker legend={`Аванса не хватает. Доплатить ${formatKop(restKop)}`} value={rest} onChange={setRest} />}
            </>
          )}
          {(method === 'mixed' || cashDue > 0) && (
            <div className={s.amounts}>
              {method === 'mixed' && (
                <TextField label="Картой, ₽" inputMode="decimal" value={cardIn} onChange={(e) => setCardIn(e.target.value)} hint={`Остальное наличными: ${formatKop(cashDue)}`} error={cardIn !== '' && mixedWrong ? 'Сумма должна быть больше нуля и меньше суммы к оплате' : undefined} />
              )}
              {cashDue > 0 && !mixedWrong && <CashReceived dueKop={cashDue} value={received} onChange={setReceived} />}
            </div>
          )}
          {cardKop > 0 && <span className={s.muted}>На терминале пациент сам выбирает карту или СБП.</span>}
        </Card>
      </div>

      <aside className={s.aside}>
        <Card accent aria-labelledby="kassa-title">
          <div className={s.kassa} id="kassa-title">
            <span className={fiscalOnline ? s.dotOn : s.dotOff} aria-hidden="true" />
            <b>{fiscalOnline ? 'Касса АТОЛ на связи' : 'Касса недоступна'}{register && `, ${register.toLowerCase()}`}</b>
          </div>
          {shift && shiftOpen && (
            <span className={s.muted}>
              Смена № {shift.number} открыта в {hhmm(shift.openedAt)} · кассир: {shift.cashier}
            </span>
          )}
          {shiftNotice}
          <ol className={s.planList}>
            {cardKop > 0 && (
              <li>
                <b>Терминал: {formatKop(cardKop)}.</b> Сначала банк. При отказе чек не пробивается.
              </li>
            )}
            {plan.receipts.map((r) => (
              <li key={r.title}>
                <b>Чек на {formatKop(r.totalKop)}.</b> Оплата: {r.tenders.map((t) => `${METHOD_LABEL[t.kind]} ${formatKop(t.amountKop)}`).join(' + ')}.
              </li>
            ))}
            <li>{eReceipt === 'none' ? 'Бумажный чек' : eReceipt === 'sms' ? 'Электронный чек пациенту по SMS' : 'Электронный чек пациенту на почту'}; акт оказанных услуг — на печать.</li>
          </ol>
          <Segmented
            legend="Электронный чек (только если пациент попросил)"
            value={eReceipt}
            onChange={setEReceipt}
            options={[
              { value: 'none', label: 'Не нужен' },
              { value: 'sms', label: 'SMS' },
              ...(ctx.patientEmail ? [{ value: 'email' as const, label: 'E-mail' }] : []),
            ]}
          />
          {pay.lostNotice}
          <Button
            variant="primary"
            size="lg"
            block
            disabled={blocked || pay.busy}
            onClick={() =>
              pay.run({
                appointmentId: visit.id,
                discountId: discount?.id,
                expectedDueKop: ctx.lines.reduce((n, l) => n + l.dueKop, 0),
                tenders,
                eReceiptTo: eReceipt === 'sms' ? visit.patientPhone : eReceipt === 'email' ? ctx.patientEmail : undefined,
              })
            }
          >
            {fiscalOnline ? 'Провести оплату' : 'Сохранить без чека'} · {formatKop(dueKop)}
          </Button>
          {inVisit && <span className={s.muted}>После оплаты услуги приёма изменить нельзя.</span>}
        </Card>
        {!fiscalOnline && (
          <Card>
            <b>Касса недоступна</b>
            <span className={s.muted}>Оплата сохранится со статусом «чек не пробит», его пробивают позже чеком коррекции в разделе «Касса».</span>
          </Card>
        )}
      </aside>
    </div>
  );
}

/** КСС-06: типовая скидка применяется сразу, разовую согласует управляющая под своей учётной записью. */
function DiscountForm({ ctx, presets, value, onChange, onClose }: { ctx: PaymentContext; presets: DiscountPreset[]; value: string; onChange: (id: string) => void; onClose: () => void }) {
  const toast = useToast();
  const [percent, setPercent] = useState('10');
  const [reason, setReason] = useState('');
  const send = useOperationalMutation(() => api.requestDiscount(ctx.appointment.id, Number(percent), reason));
  const request = ctx.discountRequest;
  const approved = request?.status === 'approved' ? request : undefined;
  return (
    <>
      <SelectField label="Скидка" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Без скидки</option>
        {presets.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}, {d.percent}%{d.maxKop ? `, до ${formatKop(d.maxKop)}` : ''}
          </option>
        ))}
        {approved && <option value={approved.id}>Разовая, {approved.percent}%, согласовано</option>}
      </SelectField>
      {request && (
        <Callout tone={request.status === 'approved' ? 'ok' : request.status === 'declined' ? 'warn' : 'info'} role="status">
          {request.status === 'pending' && `Запрос на ${request.percent}% отправлен управляющей. Пока ответа нет, можно провести оплату без скидки.`}
          {request.status === 'approved' && `${request.decidedBy ?? 'Управляющая'}: скидка ${request.percent}% согласована. Выберите её в списке.`}
          {request.status === 'declined' && `${request.decidedBy ?? 'Управляющая'}: скидка ${request.percent}% отклонена.`}
        </Callout>
      )}
      {request?.status !== 'pending' && !approved && (
        <div className={s.inline}>
          <TextField label="Разовая, %" type="number" min={1} max={50} value={percent} onChange={(e) => setPercent(e.target.value)} />
          <TextField label="Причина *" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button disabled={!reason.trim() || send.isPending} onClick={() => send.mutate(undefined, { onSuccess: () => toast.notify('Запрос отправлен управляющей.'), onError: toast.fail })}>
            Запросить
          </Button>
        </div>
      )}
      <div className={s.row}>
        <Button variant="primary" onClick={onClose}>
          Готово
        </Button>
      </div>
    </>
  );
}
