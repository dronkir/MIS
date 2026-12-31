import { Fragment, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import { useDirectory, useOperationalMutation, usePatientSummary, usePlan } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { hideEmail } from '../../domain/masks';
import { formatDate } from '../../domain/time';
import type { PlanItem, PlanStatus } from '../../domain/types';
import { consentOf, isSigned } from '../../domain/consents';
import { Badge, Button, Callout, Card, ErrorState, Kpi, LinkButton, Loading, Modal, numClass, PageHeader, Steps, Table, useToast } from '../../ui';
import { canRemoveItem, hasUnsigned, stagesHidden } from '../../domain/plan';
import { PlanChart } from './PlanChart';
import { AddServices } from './AddServices';
import { SaveTemplate, SendPlan, TransferPlan } from './PlanDialogs';
import { IncludesList, IncludesToggle, printOnlyClass } from '../shared/ServiceIncludes';
import s from './plan.module.css';
import { HealthBanner } from '../shared/HealthBanner';

const STATUS_STEPS: { key: PlanStatus; label: string }[] = [
  { key: 'draft', label: 'Черновик' },
  { key: 'agreed', label: 'Согласован' },
  { key: 'in_progress', label: 'В работе' },
  { key: 'completed', label: 'Завершён' },
];

/** Сколько стоит позиция с учётом скидки и возврата. В смете остаётся подписанная цена. */
const priceOf = (i: PlanItem) => i.priceKop - (i.discountKop ?? 0);

export function PlanPage() {
  const { planId = '' } = useParams();
  // ПЛН-05: план открыт как первый шаг начатого приёма («Новое лечение»).
  const [search] = useSearchParams();
  const visitId = search.get('visit') ?? undefined;
  const navigate = useNavigate();
  const { can } = useSession();
  const toast = useToast();
  const plan = usePlan(planId);
  const summary = usePatientSummary(plan.data?.patientId);
  const dir = useDirectory();
  /** Зубы, выбранные на формуле: на них добавляются услуги. */
  const [picked, setPicked] = useState<number[]>([]);
  const [dialog, setDialog] = useState<'send' | 'template' | 'transfer' | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const remove = useOperationalMutation((itemId: string) => api.removePlanItem(planId, itemId));
  const agree = useOperationalMutation(() => api.agreePlan(planId, plan.data!.version));
  const decline = useOperationalMutation(() => api.declineTreatment(visitId!));

  if (plan.isLoading || summary.isLoading || dir.isLoading) return <Loading />;
  if (fatal(plan.error) || !plan.data || !summary.data || !dir.data) return <ErrorState error={plan.error ?? summary.error} />;

  const p = plan.data;
  const patient = summary.data.patient;
  const doctor = dir.data.employees.find((e) => e.id === p.doctorId);
  const total = p.items.reduce((n, i) => n + i.priceKop, 0);
  const done = p.items.filter((i) => i.state === 'done');
  const doneKop = done.reduce((n, i) => n + i.priceKop, 0);
  const paid = p.items.reduce((n, i) => n + i.paidKop, 0);
  const debt = done.reduce((n, i) => n + Math.max(0, priceOf(i) - i.paidKop), 0);
  const editable = can('plan.edit') && p.status !== 'completed' && p.status !== 'cancelled';
  const current = STATUS_STEPS.findIndex((x) => x.key === p.status);
  const unsigned = hasUnsigned(p) && p.items.length > 0 && editable;
  const pending = p.agreedAt ? p.items.filter((i) => i.pendingSince) : [];
  const composite = p.items.filter((i) => (i.includes?.length ?? 0) > 0);
  const allOpen = composite.length > 0 && composite.every((i) => open.has(i.id));
  const toggle = (id: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const hideStages = stagesHidden(p);

  const doneLabel = (i: PlanItem) => {
    if (i.state === 'done') return <Badge tone="ok">Выполнено {i.doneAt ? formatDate(i.doneAt) : ''}</Badge>;
    if (!isSigned(patient, `ids_${consentOf(i)}`)) return <Badge tone="danger">Нужно ИДС</Badge>;
    if (i.state === 'in_progress') return <Badge tone="purple">В работе</Badge>;
    return <Badge>Запланировано</Badge>;
  };
  const payLabel = (i: PlanItem) =>
    i.paidKop >= priceOf(i) ? <Badge tone="ok">Оплачено</Badge> : i.paidKop > 0 ? <Badge tone="warn">Частично: {formatKop(i.paidKop)}</Badge> : <span className={s.muted}>Не оплачено</span>;

  return (
    <>
      <div className="no-print">
        <HealthBanner patientId={p.patientId} hasAlert={summary.data.hasMedicalAlert} alerts={patient.medicalAlerts} />
      </div>
      <Modal open={dialog === 'send'} title="Отправить смету на почту" onClose={() => setDialog(null)}>
        {dialog === 'send' && <SendPlan plan={p} email={can('patient.contacts.view') ? patient.email : undefined} hint={summary.data.emailHint ?? (patient.email && hideEmail(patient.email))} onDone={() => setDialog(null)} />}
      </Modal>
      <Modal open={dialog === 'transfer'} title="Передать план другому врачу" onClose={() => setDialog(null)}>
        {dialog === 'transfer' && (
          <TransferPlan plan={p} doctors={dir.data.employees} booked={summary.data.upcoming.filter((a) => a.doctorId === p.doctorId)} onDone={() => setDialog(null)} />
        )}
      </Modal>
      <Modal open={dialog === 'template'} title="Сохранить план как шаблон" onClose={() => setDialog(null)}>
        {dialog === 'template' && <SaveTemplate plan={p} onDone={() => setDialog(null)} />}
      </Modal>
      <PageHeader
        back={{ to: `/patients/${p.patientId}`, label: `${patient.lastName} ${patient.firstName[0]}. ${patient.middleName[0] ?? ''}.` }}
        title={`План лечения № ${p.number} · ${p.title}`}
        meta={
          <span className={s.muted}>
            Врач: {doctor?.shortName} · создан {formatDate(p.createdAt)} · редакция {p.version}
          </span>
        }
        actions={
          <>
            <Button className="no-print" onClick={() => window.print()}>Печать плана и сметы</Button>
            <Button className="no-print" disabled={p.items.length === 0} onClick={() => setDialog('send')}>
              Отправить на почту
            </Button>
            {can('plan.transfer') && p.status !== 'completed' && p.status !== 'cancelled' && (
              <Button className="no-print" onClick={() => setDialog('transfer')}>
                Передать другому врачу
              </Button>
            )}
            {can('plan.edit') && (
              <Button className="no-print" disabled={p.items.length === 0} onClick={() => setDialog('template')}>
                Сохранить как шаблон
              </Button>
            )}
            {editable && unsigned && !visitId && (
              <Button
                variant="primary"
                className="no-print"
                disabled={agree.isPending || p.items.length === 0}
                onClick={() => agree.mutate(undefined, { onSuccess: () => toast.notify('Подпись пациента отмечена: цены зафиксированы.'), onError: toast.fail })}
              >
                {p.agreedAt ? 'Пациент подписал изменение' : 'Пациент подписал смету'}
              </Button>
            )}
            {editable && <Button variant="danger" className="no-print" disabled title="Нужны причина и подтверждение: экран готовим">Отменить план · скоро</Button>}
          </>
        }
      />
      <div className={`${s.state} no-print`}>
        <Steps label="Статус плана" steps={STATUS_STEPS.map((x) => x.label)} current={current} />
        {pending.length > 0 && (
          <Callout tone="warn" title="Изменение плана ждёт подписи пациента">
            Новые позиции: {pending.map((i) => i.name).join(', ')} на {formatKop(pending.reduce((n, i) => n + i.priceKop, 0))}. До подписи их нельзя оказать; остальные позиции плана доступны.
          </Callout>
        )}
        {p.agreedAt ? (
          <Callout tone="info">
            Смета подписана {formatDate(p.agreedAt)}, цены зафиксированы. Изменение прейскуранта на этот план не влияет. Новые услуги добавляются по текущей цене и требуют подписи пациента под изменением.
          </Callout>
        ) : (
          !visitId && <Callout tone="warn">Новый план ещё не подписан пациентом: распечатайте смету и получите подпись. До подписи услуги плана в приёме недоступны.</Callout>
        )}
      </div>
      {p.signed.length > 0 && (
        <Card aria-labelledby="signed-title" className="no-print">
          <h2 id="signed-title">Подписанные сметы</h2>
          <span className={s.muted}>Каждая подпись хранится отдельно в том виде, в каком смету видел пациент. Последующие правки плана её не меняют.</span>
          <ul className={s.signedList}>
            {p.signed.map((v) => (
              <li key={v.revision}>
                <Link to={`/plans/${p.id}/signed/${v.revision}`}>{v.revision === 1 ? 'Смета' : `Изменение, версия ${v.revision}`}</Link>
                <span>{formatDate(v.signedAt)}</span>
                <span>{formatKop(v.totalKop)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {can('patient.medical.view') && <PlanChart key={p.id} plan={p} visitId={visitId} editable={editable} picked={picked} onPicked={setPicked} />}

      <div className={s.kpis}>
        <Kpi label="Сумма плана" value={formatKop(total)} />
        <Kpi label="Выполнено" value={`${formatKop(doneKop)} · ${done.length} из ${p.items.length}`} tone="ok" />
        <Kpi label="Оплачено" value={formatKop(paid)} />
        <Kpi label="Долг по выполненному" value={formatKop(debt)} tone={debt > 0 ? 'warn' : undefined} />
      </div>

      {composite.length > 0 && (
        <div className={`${s.tableTools} no-print`}>
          <Button variant="ghost" onClick={() => setOpen(allOpen ? new Set() : new Set(composite.map((i) => i.id)))}>
            {allOpen ? 'Свернуть состав услуг' : 'Раскрыть состав всех услуг'}
          </Button>
        </div>
      )}
      <Table caption={`План лечения № ${p.number}: услуги по этапам`}>
        <thead>
          <tr>
            <th>Зуб</th>
            <th>Услуга</th>
            <th className={printOnlyClass}>Что входит в услугу</th>
            <th className={numClass}>Цена</th>
            <th>Выполнение</th>
            <th>Оплата</th>
          </tr>
        </thead>
        <tbody>
          {p.stages.map((stage) => (
            <Fragment key={stage}>
              {!hideStages && (
                <tr className={s.stage}>
                  <th colSpan={6} scope="rowgroup">
                    {stage}
                  </th>
                </tr>
              )}
              {p.items
                .filter((i) => i.stage === stage)
                .map((i) => {
                  const listId = `inc-${i.id}`;
                  return (
                    <tr key={i.id}>
                      <td>{i.tooth}</td>
                      <td>
                        {i.name}
                        {i.pendingSince && (
                          <>
                            {' '}
                            <Badge tone="warn">Ждёт подписи пациента</Badge>
                          </>
                        )}
                        {i.addedOnVisit && (
                          <>
                            {' '}
                            <Badge tone="neutral">Добавлено на приёме {formatDate(i.addedOnVisit.at)}</Badge>
                          </>
                        )}
                        <IncludesToggle items={i.includes} open={open.has(i.id)} controls={listId} onToggle={() => toggle(i.id)} serviceName={i.name} />
                        {open.has(i.id) && <IncludesList id={listId} items={i.includes} className="no-print" />}
                        {editable && canRemoveItem(p, i) && (
                          <div className={`${s.removeItem} no-print`}>
                            <Button
                              variant="ghost"
                              aria-label={`Убрать из плана: ${i.name}${i.tooth ? `, зуб ${i.tooth}` : ''}`}
                              disabled={remove.isPending}
                              onClick={() => remove.mutate(i.id, { onSuccess: () => toast.notify('Услуга убрана из плана.'), onError: toast.fail })}
                            >
                              Убрать
                            </Button>
                          </div>
                        )}
                      </td>
                      <td className={printOnlyClass}>
                        <IncludesList items={i.includes} />
                      </td>
                      <td className={numClass}>
                        {formatKop(i.priceKop)}
                        {i.discountKop && <div className={`${s.muted} no-print`}>скидка и возврат −{formatKop(i.discountKop)}</div>}
                      </td>
                      <td>{doneLabel(i)}</td>
                      <td>{payLabel(i)}</td>
                    </tr>
                  );
                })}
            </Fragment>
          ))}
        </tbody>
      </Table>

      <div className={s.printSign}>
        <span>
          Пациент: {[patient.lastName, patient.firstName, patient.middleName].filter(Boolean).join(' ')}. План № {p.number}, редакция {p.version}, на {formatKop(total)}. С составом услуг и ценами согласен(на).
        </span>
        <span>Подпись пациента ____________________ Дата ______________</span>
      </div>

      {editable ? (
        <div className="no-print">
          <AddServices plan={p} services={dir.data.services} visitId={visitId} picked={picked} onPicked={setPicked} stagesHidden={hideStages} />
        </div>
      ) : (
        <p className={s.muted}>Администратор видит план только для просмотра и печати. У пациента может быть несколько незавершённых лечений; новое начинается кнопкой «Начать приём» → «Новое лечение».</p>
      )}
      {visitId && (
        <Card accent aria-label="Шаг приёма" className="no-print">
          <b>Шаг 1 из 2: формула и план лечения. Приём уже идёт.</b>
          <span className={s.muted}>
            Проверьте услуги выше, распечатайте смету и отметьте подпись пациента: план подписывается целиком. В приёме можно оказать только подписанные услуги плана. Пациент не готов подписать — продолжайте без лечения: будет доступна только консультация.
          </span>
          <div className={s.visitStep}>
            {unsigned && can('plan.edit') && (
              <Button
                variant="primary"
                size="lg"
                disabled={agree.isPending || p.items.length === 0}
                onClick={() =>
                  agree.mutate(undefined, {
                    onSuccess: () => navigate(`/visits/${visitId}`),
                    onError: toast.fail,
                  })
                }
              >
                {p.agreedAt ? 'Пациент подписал изменение, к приёму' : 'Пациент подписал смету, к приёму'}
              </Button>
            )}
            {!p.agreedAt && unsigned ? (
              // ПЛН-07: план подписывается целиком; не подписал — приём идёт без лечения, только консультация.
              <Button
                size="lg"
                disabled={decline.isPending}
                onClick={() => decline.mutate(undefined, { onSuccess: () => navigate(`/visits/${visitId}`), onError: toast.fail })}
              >
                Продолжить без лечения (только консультация)
              </Button>
            ) : (
              <LinkButton to={`/visits/${visitId}`} size="lg" variant={unsigned ? undefined : 'primary'}>
                {unsigned ? 'К приёму (новые позиции недоступны до подписи)' : 'Шаг 2: к приёму'}
              </LinkButton>
            )}
          </div>
        </Card>
      )}
    </>
  );
}
