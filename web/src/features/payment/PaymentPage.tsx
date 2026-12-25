import { useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import type { PaymentContext } from '../../data/contract';
import { useClinicStatus, useDirectory, useOperationalMutation, usePaymentContext } from '../../data/queries';
import { applyPercentDiscount, ATTRIBUTE_RULES, changeKop, planPayment, type Tender } from '../../domain/fiscal';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { hhmm } from '../../domain/time';
import type { Receipt } from '../../domain/types';
import {
  Badge,
  Button,
  Callout,
  Card,
  ErrorState,
  LinkButton,
  Loading,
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
import s from './payment.module.css';
import { useConfirmedCredit } from './useConfirmedCredit';

type Method = 'cash' | 'card' | 'sbp' | 'mixed';
type Tab = 'visit' | 'advance' | 'refund';

const METHOD_LABEL: Record<string, string> = { cash: 'наличные', card: 'карта', sbp: 'СБП', advance: 'зачёт аванса' };

export function PaymentPage() {
  const { appointmentId = '' } = useParams();
  const ctx = usePaymentContext(appointmentId);
  const [tab, setTab] = useState<Tab>('visit');
  const { can } = useSession();

  if (ctx.isLoading) return <Loading />;
  if (fatal(ctx.error) || !ctx.data) return <ErrorState error={ctx.error} />;
  const a = ctx.data.appointment;

  return (
    <>
      <PageHeader
        back={{ to: '/cashbox', label: 'К оплате' }}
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
          { value: 'visit', label: 'Оплата визита и долга' },
          { value: 'advance', label: 'Аванс или предоплата по плану' },
          ...(can('refund.create') ? [{ value: 'refund' as const, label: 'Возврат' }] : []),
        ]}
      />
      <TabPanel idPrefix="pay" value={tab}>
        {tab === 'visit' && <VisitPayment ctx={ctx.data} />}
        {tab === 'advance' && (
          <Card>
            <Callout tone="info" title="Аванс и предоплата — следующая итерация">
              Признак расчёта ставится автоматически: «Аванс» без перечня услуг или «Предоплата 100%» за этап плана. Форма появится вместе с эндпоинтом /payments (КСС-01).
            </Callout>
          </Card>
        )}
        {tab === 'refund' && (
          <Card>
            <Callout tone="info" title="Возврат — только управляющий">
              Экран возврата в следующем раунде дизайна (см. «Следующий раунд» на холсте макетов).
            </Callout>
          </Card>
        )}
      </TabPanel>
    </>
  );
}

function VisitPayment({ ctx }: { ctx: PaymentContext }) {
  const toast = useToast();
  const dir = useDirectory();
  const status = useClinicStatus();
  const [discountId, setDiscountId] = useState('none');
  const [method, setMethod] = useState<Method>('card');
  const [useAdvance, setUseAdvance] = useState(ctx.advanceKop > 0);
  const [single, setSingle] = useState('');
  const [cardIn, setCardIn] = useState('');
  const [cashIn, setCashIn] = useState('');
  const [received, setReceived] = useState('');
  const [oneOff, setOneOff] = useState({ open: false, percent: '10', reason: '', requested: false });
  const [result, setResult] = useState<Receipt[] | null>(null);
  const [eReceipt, setEReceipt] = useState<'none' | 'sms' | 'email'>('none');
  // Один ключ на попытку оплаты: двойной клик или повтор после сбоя сети не создаст вторую оплату.
  const idempotencyKey = useRef(crypto.randomUUID());

  const percent = dir.data?.discountPresets.find((d) => d.id === discountId)?.percent ?? 0;
  const lines = ctx.lines.map((l) => ({ ...l, dueKop: l.today ? applyPercentDiscount(l.dueKop, percent) : l.dueKop }));
  const dueKop = lines.reduce((n, l) => n + l.dueKop, 0);
  const todayDue = lines.filter((l) => l.today).reduce((n, l) => n + l.dueKop, 0);
  const advance = useAdvance ? Math.min(ctx.advanceKop, todayDue) : 0;
  const toCollect = dueKop - advance;

  const tenders: Tender[] = useMemo(() => {
    const t: Tender[] = [];
    if (advance > 0) t.push({ kind: 'advance', amountKop: advance });
    if (method === 'mixed') {
      t.push({ kind: 'card', amountKop: parseRub(cardIn) }, { kind: 'cash', amountKop: parseRub(cashIn) });
    } else {
      t.push({ kind: method, amountKop: single === '' ? toCollect : parseRub(single) });
    }
    return t.filter((x) => x.amountKop > 0);
  }, [advance, method, cardIn, cashIn, single, toCollect]);

  const plan = planPayment(
    lines.map((l) => ({ id: l.renderedServiceId, name: l.name, dueKop: l.dueKop, today: l.today })),
    tenders,
  );
  const cashDue = tenders.filter((t) => t.kind === 'cash').reduce((n, t) => n + t.amountKop, 0);
  const change = changeKop(cashDue, parseRub(received));
  const cashShort = cashDue > 0 && received !== '' && parseRub(received) < cashDue;
  const cardKop = tenders.filter((t) => t.kind === 'card' || t.kind === 'sbp').reduce((n, t) => n + t.amountKop, 0);
  const attrById = new Map(plan.receipts.flatMap((r) => r.lines).map((l) => [l.id, l.attribute]));

  const pay = useOperationalMutation(api.pay);
  const credit = useConfirmedCredit(ctx.appointment);
  const requestDiscount = useOperationalMutation(() => api.requestDiscount(ctx.appointment.id, Number(oneOff.percent), oneOff.reason));

  const shiftOpen = Boolean(status.data?.cashShift?.open);
  const fiscalOnline = Boolean(status.data?.fiscalOnline);
  const gatewayOnline = Boolean(status.data?.gatewayOnline);
  const blocked = !shiftOpen || plan.overpayKop > 0 || plan.paidKop === 0 || cashShort;

  if (result) {
    return (
      <Card accent>
        <h2>Оплата проведена</h2>
        {result.map((r) => (
          <div key={r.id} className={s.receipt}>
            <b>
              Чек № {r.number}
              {r.status !== 'done' && ' — не пробит, уйдёт чеком коррекции'}
            </b>
            {r.lines.map((l, i) => (
              <span key={i}>
                {l.name}: {formatKop(l.amountKop)} · «{l.attribute}»
              </span>
            ))}
            <span className={s.muted}>Оплата: {r.tenders.map((t) => `${METHOD_LABEL[t.method]} ${formatKop(t.amountKop)}`).join(' + ') || 'без денег'}</span>
          </div>
        ))}
        {plan.creditKop > 0 && <Callout tone="warn">В долг ушло {formatKop(plan.creditKop)}. Долг виден в карточке, в расписании и в отчёте «Должники».</Callout>}
        <div className={s.row}>
          <LinkButton to="/schedule" variant="primary">
            К расписанию
          </LinkButton>
          <Button onClick={() => toast.notify('Акт оказанных услуг уйдёт на печать после подключения шаблонов (ДОК-01).')}>Печать акта</Button>
        </div>
      </Card>
    );
  }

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
                    <Badge tone={attrById.get(l.renderedServiceId)?.includes('кредит') ? 'warn' : 'ok'}>{attrById.get(l.renderedServiceId) ?? 'Остаётся в долге'}</Badge>
                  </td>
                  <td className={numClass}>{formatKop(l.dueKop)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>
                  <b>К оплате</b>
                </td>
                <td className={numClass}>
                  <b>{formatKop(dueKop)}</b>
                </td>
              </tr>
            </tfoot>
          </Table>
        </Card>

        <Card aria-labelledby="disc-title">
          <h2 id="disc-title">Скидка</h2>
          <div className={s.row}>
            <SelectField label="Типовая скидка (список ведёт управляющий)" value={discountId} onChange={(e) => setDiscountId(e.target.value)} hint="Скидка применяется к услугам этого визита, не к долгу.">
              {(dir.data?.discountPresets ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </SelectField>
            <Button disabled={!gatewayOnline || oneOff.requested} onClick={() => setOneOff((o) => ({ ...o, open: !o.open }))} aria-expanded={oneOff.open}>
              Разовая скидка: запросить у управляющего
            </Button>
          </div>
          {!gatewayOnline && <Callout tone="warn">Шлюз недоступен: запрос разовой скидки не уйдёт, доступны только типовые.</Callout>}
          {oneOff.open && !oneOff.requested && (
            <div className={s.inline}>
              <TextField label="Размер, %" type="number" min={1} max={50} value={oneOff.percent} onChange={(e) => setOneOff((o) => ({ ...o, percent: e.target.value }))} />
              <TextField label="Причина *" value={oneOff.reason} onChange={(e) => setOneOff((o) => ({ ...o, reason: e.target.value }))} />
              <Button
                disabled={!oneOff.reason.trim() || requestDiscount.isPending}
                onClick={() =>
                  requestDiscount.mutate(undefined, {
                    onSuccess: () => {
                      setOneOff((o) => ({ ...o, requested: true, open: false }));
                      toast.notify('Запрос отправлен управляющему. Пока ответа нет, можно провести оплату без скидки.');
                    },
                    onError: toast.fail,
                  })
                }
              >
                Отправить запрос
              </Button>
            </div>
          )}
          {oneOff.requested && (
            <Callout tone="info" role="status">
              Запрос на {oneOff.percent}% отправлен управляющему. Ждём подтверждения в его учётной записи; в журнал пишутся оба.
            </Callout>
          )}
          <span className={s.muted}>Пароли и PIN управляющего на ресепшене не вводятся (НФ-06).</span>
        </Card>

        <Card aria-labelledby="method-title">
          <h2 id="method-title">Способ оплаты</h2>
          {ctx.advanceKop > 0 && (
            <label className={s.check}>
              <input type="checkbox" checked={useAdvance} onChange={(e) => setUseAdvance(e.target.checked)} />
              Зачесть аванс: на счёте {formatKop(ctx.advanceKop)}, к зачёту {formatKop(Math.min(ctx.advanceKop, todayDue))}
            </label>
          )}
          <Segmented
            legend="Способ оплаты"
            value={method}
            onChange={(m) => {
              setMethod(m);
              setSingle('');
            }}
            options={[
              { value: 'cash', label: 'Наличные' },
              { value: 'card', label: 'Карта' },
              { value: 'sbp', label: 'СБП (QR)' },
              { value: 'mixed', label: 'Карта + наличные' },
            ]}
          />
          <div className={s.amounts}>
            {method === 'mixed' ? (
              <>
                <TextField label="Карта (пин-пад), ₽" inputMode="decimal" value={cardIn} onChange={(e) => setCardIn(e.target.value)} />
                <TextField label="Наличные, ₽" inputMode="decimal" value={cashIn} onChange={(e) => setCashIn(e.target.value)} hint={`Осталось распределить: ${formatKop(Math.max(0, toCollect - parseRub(cardIn) - parseRub(cashIn)))}`} />
              </>
            ) : (
              <TextField
                label="Сумма, ₽"
                inputMode="decimal"
                value={single === '' ? kopToInput(toCollect) : single}
                onChange={(e) => setSingle(e.target.value)}
                hint="Можно принять меньше: остаток уйдёт в долг с правильным признаком в чеке."
              />
            )}
            {cashDue > 0 && <TextField label="Наличные, получено, ₽" inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value)} error={cashShort ? 'Получено меньше, чем нужно наличными' : undefined} />}
          </div>
          {cashDue > 0 && received !== '' && !cashShort && (
            <div className={s.change}>
              <span>Сдача</span>
              <b>{formatKop(change)}</b>
            </div>
          )}
          {plan.overpayKop > 0 && <Callout tone="danger" role="alert">Сумма больше долга на {formatKop(plan.overpayKop)}. Излишек оформляется отдельной операцией «Аванс».</Callout>}
          {plan.creditKop > 0 && plan.paidKop > 0 && <Callout tone="warn">Оплачено не всё: {formatKop(plan.creditKop)} уйдёт в долг. Пациент увидит это в чеке.</Callout>}
        </Card>

        <Card>
          <h2>Если пациент платит не всё</h2>
          <ul className={s.explain}>
            <li>
              <b>Платит часть.</b> Чек «Частичный расчёт и кредит» на сумму услуг, из них оплачено столько, сколько внесено. Долг сразу виден в карточке, в расписании и в отчёте «Должники».
            </li>
            <li>
              <b>Ушёл, не заплатив.</b> Кнопка «Перевести в долг» справа: в тот же день пробивается чек «Передача в кредит» на всю сумму визита.
            </li>
            <li>
              <b>Платит долг потом.</b> Отдельный чек «Оплата кредита».
            </li>
          </ul>
        </Card>
      </div>

      <aside className={s.aside}>
        <Card accent aria-labelledby="kassa-title">
          <div className={s.kassa} id="kassa-title">
            <span className={fiscalOnline ? s.dotOn : s.dotOff} aria-hidden="true" />
            <b>{fiscalOnline ? 'Касса АТОЛ на связи' : 'Касса недоступна'}</b>
          </div>
          {status.data?.cashShift?.open ? (
            <span className={s.muted}>
              Смена № {status.data.cashShift.number} открыта в {hhmm(status.data.cashShift.openedAt)} · кассир: {status.data.cashShift.cashier}
            </span>
          ) : (
            <Callout tone="danger">Кассовая смена закрыта. Откройте смену, чтобы принимать оплату.</Callout>
          )}
          <ol className={s.planList}>
            {cardKop > 0 && (
              <li>
                <b>Пин-пад: {formatKop(cardKop)}.</b> Сначала банк. При отказе чек не пробивается, сумма возвращается в форму.
              </li>
            )}
            {plan.receipts.map((r, i) => (
              <li key={r.title}>
                <b>
                  Чек {i + 1}, {r.title.toLowerCase()} {formatKop(r.totalKop)}:
                </b>{' '}
                {[...new Set(r.lines.map((l) => `«${l.attribute}»`))].join(', ')}. Оплата: {r.tenders.map((t) => `${METHOD_LABEL[t.kind]} ${formatKop(t.amountKop)}`).join(' + ') || '—'}.
              </li>
            ))}
            <li>
              {eReceipt === 'none' ? 'Бумажный чек' : `Электронный чек ${eReceipt === 'sms' ? `по SMS на ${ctx.appointment.patientPhone}` : `на ${ctx.patientEmail}`}`}; акт оказанных услуг — на печать.
            </li>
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
          <Button
            variant="primary"
            size="lg"
            block
            disabled={blocked || pay.isPending}
            onClick={() =>
              pay.mutate(
                {
                  appointmentId: ctx.appointment.id,
                  discountPercent: percent,
                  tenders,
                  idempotencyKey: idempotencyKey.current,
                  eReceiptTo: eReceipt === 'sms' ? ctx.appointment.patientPhone : eReceipt === 'email' ? ctx.patientEmail : undefined,
                },
                {
                  onSuccess: (r) => {
                    setResult(r);
                    idempotencyKey.current = crypto.randomUUID();
                  },
                  onError: toast.fail,
                },
              )
            }
          >
            {fiscalOnline ? `Провести оплату · ${formatKop(plan.paidKop)}` : `Сохранить без чека · ${formatKop(plan.paidKop)}`}
          </Button>
          <Button
            block
            disabled={!shiftOpen || credit.isPending}
            onClick={() =>
              credit.mutate(ctx.appointment.id, {
                onSuccess: (r) => setResult([r]),
                onError: toast.fail,
              })
            }
          >
            Перевести в долг (пациент ушёл)
          </Button>
          {plan.receipts.length > 1 && <span className={s.muted}>Сейчас формируется {plan.receipts.length} чека. Можно ли объединить их в один, решают бухгалтер и ОФД до 12.01.</span>}
        </Card>
        <Card>
          <b>Правило признака расчёта (кассир не меняет)</b>
          <dl className={s.rules}>
            {ATTRIBUTE_RULES.map((r) => (
              <div key={r.when}>
                <dt>{r.when}</dt>
                <dd>{r.attribute}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card>
          <b>Если касса недоступна</b>
          <span className={s.muted}>
            Кнопка меняется на «Сохранить без чека». Оплата получает статус «чек не пробит» и пробивается позже чеком коррекции. Касса и пин-пад работают в локальной сети клиники и от интернета не зависят; без интернета не уходят только чеки в ОФД — касса передаст их сама.
          </span>
        </Card>
      </aside>
      {credit.dialog}
    </div>
  );
}
