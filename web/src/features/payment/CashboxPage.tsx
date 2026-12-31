import { useState } from 'react';
import { useSession } from '../../app/session';
import { api, DATA_SOURCE } from '../../data/api';
import type { MethodSums } from '../../data/contract';
import { setMockFiscalOnline } from '../../data/mock/mockApi';
import { useCashDay, useClinicStatus, useDiscountRequests, useFiscalProblems, useKioskCashbox, useOperationalMutation, useShiftTotals, useToPay } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { addDays, formatDate, hhmm } from '../../domain/time';
import { type ClinicStatus, KIOSK_REGISTER_NAME } from '../../domain/types';
import { Badge, Button, Callout, Card, ErrorState, Loading, Modal, numClass, PageHeader, Table, TextField, useToast } from '../../ui';
import { ToPayQueue } from '../shared/ToPayQueue';
import { CashDay } from './CashDay';
import { KioskCashbox } from './KioskCashbox';
import s from './payment.module.css';

export function CashboxPage() {
  const status = useClinicStatus();
  const { can, today } = useSession();
  // Прошлые смены видит только управляющая (матрица ролей ТЗ).
  const byDays = DATA_SOURCE === 'demo' && can('report.clinic.view');
  const [day, setDay] = useState(today);
  const past = byDays && day !== today;
  const firstDate = useCashDay(today, byDays).data?.firstDate;
  const [kioskView, setKioskView] = useState(false);
  const doubts = useKioskCashbox().data?.doubts.length ?? 0;
  const shift = status.data?.cashShift;
  const registers = status.data?.registers;
  const unchosen = registers !== undefined && !registers.some((r) => r.current);
  return (
    <>
      <PageHeader title="Касса" meta={status.data && (shift ? <span>Смена № {shift.number} открыта {formatDate(shift.openedAt)} в {hhmm(shift.openedAt)}</span> : <span>{unchosen ? 'Касса не выбрана' : 'Смена закрыта'}</span>)} />
      {byDays && (
        <div className={s.row} role="group" aria-label="Смена за день">
          <TextField label="Смена за день" type="date" value={day} min={firstDate} max={today} onChange={(e) => e.target.value && e.target.value <= today && setDay(e.target.value)} />
          <Button aria-label="Предыдущий день" disabled={!firstDate || day <= firstDate} onClick={() => setDay(addDays(day, -1))}>
            ←
          </Button>
          <Button aria-label="Следующий день" disabled={!past} onClick={() => setDay(addDays(day, 1))}>
            →
          </Button>
          {past && (
            <Button variant="primary" onClick={() => setDay(today)}>
              К сегодняшней смене
            </Button>
          )}
        </div>
      )}
      {past ? (
        <>
          <Callout tone="info">Прошлый день открыт только для просмотра. Оплаты и возвраты проводит сегодняшняя смена.</Callout>
          <CashDay key={day} date={day} />
        </>
      ) : (
        <>
          {can('discount.approve') && <DiscountRequests />}
          <ToPayQueue full />
          <Problems />
          {registers && registers.length > 1 && <Registers list={registers} kioskView={kioskView} onKiosk={setKioskView} />}
          {DATA_SOURCE === 'demo' && (kioskView || doubts > 0) && <KioskCashbox />}
          {status.isLoading && <Loading />}
          {status.error && !status.data && <ErrorState error={status.error} />}
          {status.data && !unchosen && !kioskView && <Shift status={status.data} />}
          {byDays && <CashDay date={today} />}
          {DATA_SOURCE === 'demo' && status.data && !unchosen && !kioskView && <DemoFiscal online={status.data.fiscalOnline} />}
        </>
      )}
    </>
  );
}

/** Касса стоит в кабинете каждого врача. Выбранная действует и на экране оплаты. Кассу киоска можно только посмотреть: сотрудник через неё деньги не принимает. */
function Registers({ list, kioskView, onKiosk }: { list: NonNullable<ClinicStatus['registers']>; kioskView: boolean; onKiosk: (on: boolean) => void }) {
  const toast = useToast();
  const select = useOperationalMutation(api.selectRegister);
  const mine = list.find((r) => r.current);
  return (
    <div className={s.row} role="group" aria-label="Кассы клиники">
      <span>{mine ? 'Касса:' : 'Выберите кассу своего кабинета:'}</span>
      {list.map((r) => (
        <Button key={r.roomId} variant={r.current && !kioskView ? 'primary' : undefined} aria-pressed={r.current && !kioskView} disabled={select.isPending} onClick={() => (onKiosk(false), select.mutate(r.roomId, { onError: toast.fail }))}>
          {r.name}: {r.open ? 'смена открыта' : 'смена закрыта'}
        </Button>
      ))}
      {DATA_SOURCE === 'demo' && (
        <Button variant={kioskView ? 'primary' : undefined} aria-pressed={kioskView} onClick={() => onKiosk(true)}>
          {KIOSK_REGISTER_NAME}
        </Button>
      )}
      {kioskView && mine && <span className={s.muted}>Это просмотр. Ваши оплаты по-прежнему идут в кассу «{mine.name}».</span>}
    </div>
  );
}

/** СБП проходит через терминал и считается вместе с картами. */
const withTerminal = ({ cash, card, sbp }: MethodSums) => ({ cash, card: card + sbp });
const METHODS: ['cash' | 'card', string][] = [
  ['cash', 'Наличные'],
  ['card', 'Карта'],
];
const total = (m: MethodSums) => m.cash + m.card + m.sbp;

/** КСС-05: открытие, итоги, X-отчёт и закрытие с Z-отчётом. */
function Shift({ status: { cashShift, fiscalOnline, registers } }: { status: ClinicStatus }) {
  const toast = useToast();
  const register = registers?.find((r) => r.current);
  // Каждую смену держат только визиты её кабинета. Приём из кабинета без кассы держит все.
  const waiting = useToPay().data?.filter((q) => q.visitDueKop > 0).filter((q) => !register || q.roomId === register.roomId || !registers?.some((r) => r.roomId === q.roomId)).length ?? 0;
  const totals = useShiftTotals(cashShift !== null).data;
  const [closing, setClosing] = useState(false);
  const open = useOperationalMutation(api.openCashShift);
  const close = useOperationalMutation(api.closeCashShift);
  const x = useOperationalMutation(api.printXReport);

  if (!cashShift)
    return (
      <Card accent aria-labelledby="shift-title">
        <h2 id="shift-title">Кассовая смена закрыта</h2>
        <span className={s.muted}>Без открытой смены нельзя принять оплату, аванс и сделать возврат.</span>
        <div className={s.row}>
          <Button variant="primary" disabled={open.isPending} onClick={() => open.mutate(undefined, { onSuccess: () => toast.notify('Смена открыта.'), onError: toast.fail })}>
            Открыть смену
          </Button>
        </div>
      </Card>
    );

  return (
    <Card aria-labelledby="shift-title">
      <div className={s.row}>
        <h2 id="shift-title">Смена № {cashShift.number}</h2>
        <Badge tone={fiscalOnline ? 'ok' : 'danger'}>{fiscalOnline ? 'Касса АТОЛ на связи' : 'Касса недоступна'}</Badge>
      </div>
      {cashShift.expired && <Callout tone="danger">Смена открыта больше суток: касса не пробьёт ни одного чека. Закройте её и откройте новую.</Callout>}
      {totals && (
        <Table caption="Итоги смены по данным МиниМис">
          <thead>
            <tr>
              <th>Способ</th>
              <th className={numClass}>Принято</th>
              <th className={numClass}>Возвращено</th>
              <th className={numClass}>Итого</th>
            </tr>
          </thead>
          <tbody>
            {METHODS.map(([m, label]) => (
              <tr key={m}>
                <td>{label}</td>
                <td className={numClass}>{formatKop(withTerminal(totals.received)[m])}</td>
                <td className={numClass}>{formatKop(withTerminal(totals.refunded)[m])}</td>
                <td className={numClass}>{formatKop(withTerminal(totals.received)[m] - withTerminal(totals.refunded)[m])}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>
                <b>Всего</b>
              </td>
              <td className={numClass}>{formatKop(total(totals.received))}</td>
              <td className={numClass}>{formatKop(total(totals.refunded))}</td>
              <td className={numClass}>
                <b>{formatKop(total(totals.received) - total(totals.refunded))}</b>
              </td>
            </tr>
          </tfoot>
        </Table>
      )}
      <div className={s.row}>
        <Button disabled={!fiscalOnline || x.isPending} onClick={() => x.mutate(undefined, { onSuccess: () => toast.notify('X-отчёт отправлен на кассу.'), onError: toast.fail })}>
          Напечатать X-отчёт
        </Button>
        <Button disabled={waiting > 0 && !cashShift.expired} onClick={() => setClosing(true)}>
          Закрыть смену
        </Button>
        {waiting > 0 && !cashShift.expired && <span className={s.muted}>Закрыть нельзя: в очереди «К оплате»{register && `, ${register.name.toLowerCase()},`} пациентов: {waiting}.</span>}
      </div>
      <Modal open={closing} title={`Закрыть смену № ${cashShift.number}?`} onClose={() => setClosing(false)}>
        <p>
          {fiscalOnline ? 'Касса напечатает Z-отчёт.' : 'Касса не на связи: Z-отчёт не напечатается и останется в списке «Касса не напечатала».'} Оплаты после этого примет только новая смена.
        </p>
        {totals && (
          <p>
            Наличных за смену, без размена: <b>{formatKop(totals.received.cash - totals.refunded.cash)}</b>. Пересчитайте ящик.
          </p>
        )}
        <div className={s.row}>
          <Button
            variant="primary"
            disabled={close.isPending}
            onClick={() =>
              close.mutate(cashShift.number, {
                onSuccess: () => toast.notify('Смена закрыта.'),
                onError: toast.fail,
                onSettled: () => setClosing(false),
              })
            }
          >
            Закрыть смену
          </Button>
          <Button onClick={() => setClosing(false)}>Отмена</Button>
        </div>
      </Modal>
    </Card>
  );
}

/** КСС-07: деньги приняты, а чека нет. */
function Problems() {
  const { data = [] } = useFiscalProblems();
  const toast = useToast();
  const punch = useOperationalMutation(api.correctReceipt);
  if (data.length === 0) return null;
  return (
    <Card aria-labelledby="problems-title">
      <h2 id="problems-title">Касса не напечатала: {data.length}</h2>
      <span className={s.muted}>Деньги в МиниМис уже учтены. Перед печатью сервер спросит кассу, не пробит ли чек, поэтому второй такой же не появится.</span>
      <Table caption="Документы, которые касса не напечатала">
        <thead>
          <tr>
            <th>Документ</th>
            <th>Пациент</th>
            <th className={numClass}>Сумма</th>
            <th>Причина</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {data.map((p) => (
            <tr key={p.id}>
              <td>
                {p.title}
                <span className={s.muted}>
                  {p.registerName}, № {p.number}, {formatDate(p.createdAt)} {hhmm(p.createdAt)}
                </span>
              </td>
              <td>{p.patientName ?? '—'}</td>
              <td className={numClass}>{p.patientName ? formatKop(p.amountKop) : '—'}</td>
              <td>{p.error ?? '—'}</td>
              <td>
                {p.inProgress ? (
                  <Badge tone="info">Печатается</Badge>
                ) : (
                  <Button disabled={punch.isPending} onClick={() => punch.mutate(p.id, { onSuccess: () => toast.notify('Отправлено на кассу.'), onError: toast.fail })}>
                    {p.patientName ? 'Пробить чеком коррекции' : 'Повторить'}
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

/** КСС-06: разовую скидку управляющая согласует под своей учётной записью, а не паролем на ресепшене. */
function DiscountRequests() {
  const { data = [] } = useDiscountRequests(true);
  const toast = useToast();
  const decide = useOperationalMutation((a: { id: string; approve: boolean }) => api.decideDiscount(a.id, a.approve));
  if (data.length === 0) return null;
  const run = (id: string, approve: boolean) => decide.mutate({ id, approve }, { onSuccess: () => toast.notify(approve ? 'Скидка согласована.' : 'Скидка отклонена.'), onError: toast.fail });
  return (
    <Card accent aria-labelledby="requests-title">
      <h2 id="requests-title">Просят разовую скидку: {data.length}</h2>
      <Table caption="Запросы разовой скидки">
        <thead>
          <tr>
            <th>Пациент</th>
            <th className={numClass}>Визит</th>
            <th className={numClass}>Скидка</th>
            <th>Причина</th>
            <th>Кто просит</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.id}>
              <td>{d.patientName}</td>
              <td className={numClass}>{formatKop(d.visitDueKop)}</td>
              <td className={numClass}>{d.percent} %</td>
              <td>{d.reason}</td>
              <td>
                {d.requestedBy}, {hhmm(d.requestedAt)}
              </td>
              <td>
                <div className={s.row}>
                  <Button variant="primary" disabled={decide.isPending} onClick={() => run(d.id, true)}>
                    Согласовать
                  </Button>
                  <Button disabled={decide.isPending} onClick={() => run(d.id, false)}>
                    Отклонить
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function DemoFiscal({ online }: { online: boolean }) {
  const set = useOperationalMutation(async (value: boolean) => setMockFiscalOnline(value));
  return (
    <Card>
      <label className={s.check}>
        <input type="checkbox" checked={!online} onChange={(e) => set.mutate(!e.target.checked)} />
        Демо: касса АТОЛ не на связи
      </label>
      <span className={s.muted}>Только в демо. Оплаты сохранятся без чека и появятся в списке «Касса не напечатала».</span>
    </Card>
  );
}
