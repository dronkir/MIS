import { Fragment, useState } from 'react';
import { useParams } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { useDirectory, useOperationalMutation, usePatientSummary, usePlan } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import type { PlanItem, PlanStatus } from '../../domain/types';
import { isSigned } from '../../domain/consents';
import { Badge, Button, Callout, Card, controlClass, ErrorState, Kpi, Loading, MedicalBanner, numClass, PageHeader, Steps, Table, useToast } from '../../ui';
import s from './plan.module.css';

const STATUS_STEPS: { key: PlanStatus; label: string }[] = [
  { key: 'draft', label: 'Черновик' },
  { key: 'agreed', label: 'Согласован' },
  { key: 'in_progress', label: 'В работе' },
  { key: 'completed', label: 'Завершён' },
];

export function PlanPage() {
  const { planId = '' } = useParams();
  const { can } = useSession();
  const toast = useToast();
  const plan = usePlan(planId);
  const summary = usePatientSummary(plan.data?.patientId);
  const dir = useDirectory();
  const [add, setAdd] = useState({ serviceId: '', tooth: '', stage: '' });
  const addItem = useOperationalMutation(() => api.addPlanItem(planId, add.stage || plan.data!.stages[0], add.serviceId, add.tooth));

  if (plan.isLoading || summary.isLoading || dir.isLoading) return <Loading />;
  if (plan.error || !plan.data || !summary.data || !dir.data) return <ErrorState error={plan.error ?? summary.error} />;

  const p = plan.data;
  const patient = summary.data.patient;
  const doctor = dir.data.employees.find((e) => e.id === p.doctorId);
  const total = p.items.reduce((n, i) => n + i.priceKop, 0);
  const done = p.items.filter((i) => i.state === 'done');
  const doneKop = done.reduce((n, i) => n + i.priceKop, 0);
  const paid = p.items.reduce((n, i) => n + i.paidKop, 0);
  const debt = done.reduce((n, i) => n + Math.max(0, i.priceKop - i.paidKop), 0);
  const editable = can('plan.edit') && p.status !== 'completed' && p.status !== 'cancelled';
  const current = STATUS_STEPS.findIndex((x) => x.key === p.status);

  const doneLabel = (i: PlanItem) => {
    if (i.state === 'done') return <Badge tone="ok">Выполнено {i.doneAt ? formatDate(i.doneAt) : ''}</Badge>;
    const svc = dir.data!.services.find((x) => x.id === i.serviceId);
    if (svc && !isSigned(patient, `ids_${svc.idsKind}`)) return <Badge tone="danger">Нужно ИДС</Badge>;
    if (i.state === 'in_progress') return <Badge tone="purple">В работе</Badge>;
    return <Badge>Запланировано</Badge>;
  };
  const payLabel = (i: PlanItem) =>
    i.paidKop >= i.priceKop ? <Badge tone="ok">Оплачено</Badge> : i.paidKop > 0 ? <Badge tone="warn">Частично: {formatKop(i.paidKop)}</Badge> : <span className={s.muted}>Не оплачено</span>;

  return (
    <>
      <MedicalBanner hasAlert={summary.data.hasMedicalAlert} alerts={patient.medicalAlerts} />
      <PageHeader
        back={{ to: `/patients/${p.patientId}`, label: `${patient.lastName} ${patient.firstName[0]}. ${patient.middleName[0] ?? ''}.` }}
        title={`План лечения № ${p.number}`}
        meta={
          <span className={s.muted}>
            Врач: {doctor?.shortName} · создан {formatDate(p.createdAt)}
          </span>
        }
        actions={
          <>
            <Button onClick={() => window.print()}>Печать плана и сметы</Button>
            {editable && <Button variant="danger" onClick={() => toast.notify('Отмена плана требует причины и подтверждения — экран в следующем раунде.')}>Отменить план</Button>}
          </>
        }
      />
      <Steps label="Статус плана" steps={STATUS_STEPS.map((x) => x.label)} current={current} />
      {p.agreedAt && p.status !== 'draft' ? (
        <Callout tone="info">
          Цены зафиксированы при согласовании {formatDate(p.agreedAt)}. Изменение прейскуранта на этот план не влияет. Новые услуги добавляются по текущей цене и требуют повторного согласования (ПЛН-03).
        </Callout>
      ) : (
        <Callout tone="warn">План изменён и ждёт согласования с пациентом: распечатайте смету и получите подпись.</Callout>
      )}

      <div className={s.kpis}>
        <Kpi label="Сумма плана" value={formatKop(total)} />
        <Kpi label="Выполнено" value={`${formatKop(doneKop)} · ${done.length} из ${p.items.length}`} tone="ok" />
        <Kpi label="Оплачено" value={formatKop(paid)} />
        <Kpi label="Долг по выполненному" value={formatKop(debt)} tone={debt > 0 ? 'warn' : undefined} />
      </div>

      <Table caption={`План лечения № ${p.number}: услуги по этапам`}>
        <thead>
          <tr>
            <th>Зуб</th>
            <th>Услуга</th>
            <th className={numClass}>Цена</th>
            <th>Выполнение</th>
            <th>Оплата</th>
          </tr>
        </thead>
        <tbody>
          {p.stages.map((stage) => (
            <Fragment key={stage}>
              <tr className={s.stage}>
                <th colSpan={5} scope="rowgroup">
                  {stage}
                </th>
              </tr>
              {p.items
                .filter((i) => i.stage === stage)
                .map((i) => (
                  <tr key={i.id}>
                    <td>{i.tooth}</td>
                    <td>{i.name}</td>
                    <td className={numClass}>{formatKop(i.priceKop)}</td>
                    <td>{doneLabel(i)}</td>
                    <td>{payLabel(i)}</td>
                  </tr>
                ))}
            </Fragment>
          ))}
        </tbody>
      </Table>

      {editable ? (
        <Card aria-labelledby="add-title">
          <h2 id="add-title">Добавить услугу в план</h2>
          <div className={s.addRow}>
            <label>
              <span className="visually-hidden">Этап</span>
              <select className={controlClass} value={add.stage} onChange={(e) => setAdd((a) => ({ ...a, stage: e.target.value }))}>
                {p.stages.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="visually-hidden">Зуб</span>
              <input className={controlClass} placeholder="Зуб" inputMode="numeric" value={add.tooth} onChange={(e) => setAdd((a) => ({ ...a, tooth: e.target.value }))} />
            </label>
            <label className={s.grow}>
              <span className="visually-hidden">Услуга</span>
              <select className={controlClass} value={add.serviceId} onChange={(e) => setAdd((a) => ({ ...a, serviceId: e.target.value }))}>
                <option value="">Услуга из прейскуранта…</option>
                {dir.data.services.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} · {formatKop(x.priceKop)}
                  </option>
                ))}
              </select>
            </label>
            <Button
              disabled={!add.serviceId || addItem.isPending}
              onClick={() =>
                addItem.mutate(undefined, {
                  onSuccess: () => {
                    setAdd({ serviceId: '', tooth: '', stage: '' });
                    toast.notify('Услуга добавлена. План ждёт повторного согласования с пациентом.');
                  },
                  onError: toast.fail,
                })
              }
            >
              Добавить
            </Button>
          </div>
        </Card>
      ) : (
        <p className={s.muted}>Администратор видит план только для просмотра и печати. Один активный план на пациента: новый можно начать только после завершения или отмены текущего.</p>
      )}
    </>
  );
}
