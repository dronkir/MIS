import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { fatal, useOnline } from '../../data/connection';
import type { CloseEncounterInput, EncounterView } from '../../data/contract';
import { useDirectory, useEncounter, useOperationalMutation, usePatientSummary } from '../../data/queries';
import { openVisitDraft, useVisitDraft, type DraftStatus } from '../../data/visitDraft';
import { LOWER_JAW, UPPER_JAW } from '../../domain/dental';
import { consentOf, coveringDoc, IDS_LABEL, idsKindsFor, isSigned } from '../../domain/consents';
import { formatKop } from '../../domain/money';
import { hasUnsigned, isItemAgreed, plannedTeeth, teethText, toggleTooth } from '../../domain/plan';
import { ageOn, clinicParts, formatDate, hhmm } from '../../domain/time';
import type { ConsentKind, Diagnosis, Employee, Encounter, IdsKind, Patient, PlanItem, Service } from '../../domain/types';
import { Badge, Button, Callout, Card, controlClass, ErrorState, LinkButton, Loading, PageHeader, SelectField, TextArea, useToast } from '../../ui';
import { StatusBadge } from '../shared/AppointmentBadges';
import { ConfirmServices } from './ConfirmServices';
import { DentalChart } from './DentalChart';
import { PlanExpander } from '../plan/PlanItems';
import { DiaryTemplates } from './DiaryTemplates';
import { IncludesList, IncludesToggle } from '../shared/ServiceIncludes';
import { collectIdsInterventions, useIdsPrint } from '../shared/IdsPrint';
import s from './visit.module.css';
import { HealthBanner } from '../shared/HealthBanner';

/** `field` — имя поля, к которому ведёт замечание. */
interface CloseError {
  field: string;
  text: string;
}

const focusField = (name: string) => {
  const el = document.getElementsByName(name)[0];
  el?.focus({ preventScroll: true });
  el?.scrollIntoView?.({ block: 'center' });
};

function SaveStatus({ status, savedAt }: { status: DraftStatus; savedAt?: string }) {
  if (status === 'failed') return <span className={s.unsaved}>Не сохранено. Текст остаётся на экране, сохраним, как появится связь</span>;
  if (status !== 'saved') return <span className={s.saveNote}>Сохраняю…</span>;
  return <span className={s.saveNote}>{savedAt ? `Сохранено в ${hhmm(savedAt)}` : 'Дневник сохраняется сам'}</span>;
}

type DraftService = CloseEncounterInput['services'][number] & { key: string };

const FIELDS: { key: keyof Pick<Encounter, 'complaints' | 'anamnesis' | 'objective' | 'treatment' | 'recommendations'>; label: string; rows: number }[] = [
  { key: 'complaints', label: 'Жалобы', rows: 2 },
  { key: 'anamnesis', label: 'Анамнез', rows: 2 },
  { key: 'objective', label: 'Объективно', rows: 2 },
  { key: 'treatment', label: 'Лечение', rows: 3 },
  { key: 'recommendations', label: 'Рекомендации', rows: 2 },
];

const NO_TOOTH = 'none';

/** Диагноз ставится каждому выбранному зубу отдельной записью; уже поставленный не повторяется. */
export function addDiagnosis(list: Diagnosis[], d: Diagnosis, teeth: number[]): Diagnosis[] {
  const wanted = teeth.length > 0 ? [...teeth].sort((x, y) => x - y).map(String) : [undefined];
  return [...list, ...wanted.filter((tooth) => !list.some((x) => x.code === d.code && x.tooth === tooth)).map((tooth) => ({ ...d, tooth }))];
}

const RECALL = [
  { v: '', label: 'Не назначать' },
  { v: '1', label: '1 неделя' },
  { v: '2', label: '2 недели' },
  { v: '4', label: '1 месяц' },
  { v: '13', label: '3 месяца' },
  { v: '26', label: '6 месяцев' },
];

export function VisitPage() {
  const { appointmentId = '' } = useParams();
  const enc = useEncounter(appointmentId);
  const summary = usePatientSummary(enc.data?.appointment.patientId);
  const dir = useDirectory();
  // Черновик открывается только на свежем ответе сервера: старая копия из кэша легла бы поверх сохранённого позже текста.
  if (enc.isLoading || !enc.isFetchedAfterMount || dir.isLoading || summary.isLoading) return <Loading what="Открываю приём" />;
  if (fatal(enc.error) || !enc.data || !dir.data || !summary.data) return <ErrorState error={enc.error ?? summary.error ?? dir.error} />;
  return (
    <VisitEditor
      key={enc.data.appointment.id}
      view={enc.data}
      patient={summary.data.patient}
      services={dir.data.services}
      icd10={dir.data.icd10}
      snippets={dir.data.diarySnippets}
      doctor={dir.data.employees.find((e) => e.id === enc.data!.appointment.doctorId)}
      clinicAddress={dir.data.clinicAddress}
    />
  );
}

function VisitEditor({
  view,
  patient,
  services,
  icd10,
  snippets,
  doctor,
  clinicAddress,
}: {
  view: EncounterView;
  doctor?: Employee;
  clinicAddress: string;
  patient: Patient;
  services: Service[];
  icd10: Diagnosis[];
  snippets: { title: string; field: string; text: string }[];
}) {
  const { can, today, user } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const a = view.appointment;
  // TL-1: вести приём может только лечащий врач.
  const ownVisit = user.doctorId === a.doctorId;
  const editable = a.status === 'in_chair' && !a.postponedAt && can('encounter.edit') && ownVisit;

  // ЗФ-05: в приёме формула только для информации — правится она в плане лечения.
  const ownChart = view.charts.find((c) => c.appointmentId === a.id);
  const current = ownChart ?? view.charts[0];
  const previous = view.charts.filter((c) => c.id !== current?.id);
  const teeth = current?.teeth ?? {};
  const marked = plannedTeeth(view.plan);
  /** Пусто значит «ещё не выбраны»: зуб в диагноз попадает только по явному выбору врача. */
  const [teethPicked, setTeethPicked] = useState<number[]>(() => (marked.length === 1 ? marked : []));
  const [noTooth, setNoTooth] = useState(false);
  const pickTeeth = (list: number[]) => {
    setTeethPicked(list);
    setNoTooth(false);
  };
  const toothChosen = noTooth || teethPicked.length > 0;
  const [compareId, setCompareId] = useState('');
  const compare = previous.find((c) => c.id === compareId);

  const online = useOnline();
  const [store] = useState(() => openVisitDraft(user.userId, view.encounter));
  const draftState = useVisitDraft(store);
  const encounter = editable ? draftState.encounter : view.encounter;
  const setEncounter = store.edit;
  const [dxQuery, setDxQuery] = useState('');
  const [closeErrors, setCloseErrors] = useState<CloseError[]>([]);
  const [openIncludes, setOpenIncludes] = useState<Set<string>>(new Set());
  const toggleIncludes = (key: string) =>
    setOpenIncludes((o) => {
      const n = new Set(o);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const hasIds = (x: { idsKind: IdsKind; consultation?: boolean }) => isSigned(patient, `ids_${consentOf(x)}`) || Boolean(a.emergencyReason);
  // ПЛН-07: «Продолжить без лечения» — доступна только консультация, подпись плана для неё не нужна.
  const declined = Boolean(a.treatmentDeclinedAt);
  // ПЛН-06: оказать можно только то, что пациент подписал в плане (экстренный приём — исключение).
  const agreed = (i: PlanItem) => (declined ? i.consultation : Boolean(a.emergencyReason) || isItemAgreed(view.plan!, i));

  // Выбранные услуги каждый раз сверяются с планом: выполненная, неподписанная или запрещённая отказом выпадает сама.
  const draft = draftState.services.flatMap((key): DraftService[] => {
    const [kind, id] = key.split(':');
    if (kind === 'plan') {
      const item = view.plan?.items.find((i) => i.id === id);
      if (!item || item.state === 'done' || !hasIds(item) || !agreed(item)) return [];
      return [{ key, serviceId: item.serviceId, name: item.name, tooth: item.tooth, qty: 1, priceKop: item.priceKop, includes: item.includes, source: 'plan', sourceNote: `Из плана № ${view.plan!.number}, по цене плана`, planItemId: item.id }];
    }
    const svc = services.find((x) => x.id === id);
    if (!declined || !svc || !view.plan) return [];
    return [{ key, serviceId: svc.id, name: svc.name, qty: 1, priceKop: svc.priceKop, includes: svc.includes, source: 'pricelist', sourceNote: `Без лечения: консультация, запишется в план № ${view.plan.number}` }];
  });
  const planItems = (view.plan?.items ?? []).filter((i) => i.state !== 'done' && !draft.some((d) => d.planItemId === i.id));
  // Консультации прейскуранта при отказе — только тех видов, которых ещё нет среди позиций плана.
  const extraConsults = declined
    ? services.filter((x) => x.consultation && !x.archived && !planItems.some((i) => i.serviceId === x.id) && !draft.some((d) => d.serviceId === x.id))
    : [];
  const resume = useOperationalMutation(() => api.resumeVisit(a.id));
  // Сначала дневник, потом отметка: если сохранить не удалось, приём остаётся открытым.
  const postpone = useOperationalMutation(async () => {
    await store.flush();
    await api.postponeVisit(a.id);
  });
  const decline = useOperationalMutation(() => api.declineTreatment(a.id));

  const addService = (key: string) => {
    if (!key) return;
    setCloseErrors((es) => es.filter((e) => e.field !== 'visit-service'));
    store.setServices((keys) => [...new Set([...keys, key])]);
  };

  // После оплаты состав услуг заморожен: его показывает сервер, а не черновик.
  const paid = Boolean(a.servicesPaidAt);
  const servicesOpen = editable && !paid;
  const shownServices = servicesOpen ? draft : view.services;
  const total = paid ? view.services.reduce((n, x) => n + x.paidKop, 0) : shownServices.reduce((n, x) => n + x.priceKop * x.qty, 0);
  const discountKop = paid ? view.services.reduce((n, x) => n + (x.discountKop ?? 0), 0) : 0;

  const dxMatches = useMemo(() => {
    const q = dxQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    return icd10.filter((d) => d.code.toLowerCase().startsWith(q) || d.name.toLowerCase().includes(q)).slice(0, 6);
  }, [dxQuery, icd10]);

  const close = useOperationalMutation(() =>
    store.close((text) => api.closeEncounter({ appointmentId: a.id, encounter: text, services: draft.map(({ key: _k, ...rest }) => rest) })),
  );

  const noServices: CloseError = { field: 'visit-service', text: 'Добавьте оказанные услуги: без них оплату принять нельзя.' };
  const bill = useOperationalMutation(() => api.billEncounter({ appointmentId: a.id, services: draft.map(({ key: _k, ...rest }) => rest) }));
  const [confirming, setConfirming] = useState(false);
  const onPay = () => {
    setCloseErrors(draft.length === 0 ? [noServices] : []);
    setConfirming(draft.length > 0);
  };
  const onConfirmed = () => bill.mutate(undefined, { onSuccess: () => navigate(`/payment/${a.id}`), onError: toast.fail, onSettled: () => setConfirming(false) });

  const onClose = () => {
    const errs: CloseError[] = [];
    if (shownServices.length === 0) errs.push(noServices);
    if (encounter.diagnoses.length === 0) errs.push({ field: 'visit-dx', text: 'Укажите диагноз по МКБ-10.' });
    if (!encounter.treatment.trim()) errs.push({ field: 'visit-treatment', text: 'Заполните поле «Лечение».' });
    setCloseErrors(errs);
    if (errs.length > 0) return;
    close.mutate(undefined, {
      onSuccess: () => {
        toast.notify(paid ? 'Приём закрыт, услуги оплачены.' : total > 0 ? `Приём закрыт без оплаты. ${formatKop(total)} ждёт в очереди «К оплате».` : 'Приём закрыт.');
        navigate('/my-day');
      },
      onError: toast.fail,
    });
  };

  const setField = (k: keyof Encounter, v: string) => setEncounter((e) => ({ ...e, [k]: v }));

  // Печать ИДС из приёма: врач печатает бланк, разъясняет, пациент подписывает,
  // врач отмечает подписание — и услуги этого вида сразу можно добавить в оказанные.
  const idsPrint = useIdsPrint();
  const signIds = useOperationalMutation((kind: ConsentKind) => api.markDocument(patient.id, `ids_${kind}`, 'sign'));
  const idsSources = [
    ...shownServices,
    ...(view.plan?.items ?? []).filter((i) => i.state !== 'done'),
    ...a.serviceIds.map((id) => ({ serviceId: id, name: services.find((x) => x.id === id)?.name ?? '', tooth: undefined })),
  ];
  // В приёме только те согласия, что нужны сейчас. Все остальные лежат в документах пациента.
  const idsRows = idsKindsFor(idsSources.flatMap((x) => ('idsKind' in x ? x : (services.find((v) => v.id === x.serviceId) ?? []))), a.firstVisit);
  const missingKinds = idsRows.filter((k) => !isSigned(patient, `ids_${k}`));
  const printIds = (kind: ConsentKind) =>
    idsPrint.print({
      kind,
      patient,
      doctorName: doctor?.fullName ?? user.name,
      date: clinicParts(a.start).date,
      clinicAddress,
      interventions: collectIdsInterventions(kind, idsSources, services),
    });

  return (
    <div className={s.page}>
      {idsPrint.portal}
      {confirming && servicesOpen && <ConfirmServices patientName={a.patientFullName} services={draft} totalKop={total} busy={bill.isPending} onConfirm={onConfirmed} onClose={() => setConfirming(false)} />}
      <HealthBanner patientId={a.patientId} hasAlert={view.medicalAlerts.length > 0} alerts={view.medicalAlerts} sticky />
      {editable && missingKinds.length > 0 && !a.emergencyReason && (
        <span className={s.muted}>Нет ИДС на: {missingKinds.map((k) => IDS_LABEL[k]).join(', ')}. Такие услуги нельзя добавить в оказанные.</span>
      )}
      {a.emergencyReason && (
        <Callout tone="danger" title="Экстренный приём без согласия">
          {a.emergencyReason}
        </Callout>
      )}
      <PageHeader
        title={`${patient.lastName} ${patient.firstName[0]}. ${patient.middleName ? `${patient.middleName[0]}.` : ''}, ${ageOn(patient.birthDate, today)} лет`}
        meta={
          <>
            <StatusBadge status={a.status} />
            <span className={s.muted}>
              {a.startedAt ? `Начат в ${hhmm(a.startedAt)} · ` : ''}запланировано {hhmm(a.start)}–{hhmm(a.end)}
            </span>
          </>
        }
        actions={
          <>
            <LinkButton to={`/patients/${a.patientId}`}>Карточка</LinkButton>
            {view.plan && <LinkButton to={`/plans/${view.plan.id}${editable ? `?visit=${a.id}` : ''}`}>План № {view.plan.number}</LinkButton>}
            <Button className="no-print" onClick={() => window.print()}>Печать услуг приёма</Button>
          </>
        }
      />
      {view.plan ? (
        <div>
          <span className={s.muted}>
            Лечение: план № {view.plan.number} «{view.plan.title}»
          </span>
          <PlanExpander planId={view.plan.id} number={view.plan.number} />
        </div>
      ) : (
        a.status !== 'booked' && a.status !== 'confirmed' && a.status !== 'arrived' && <span className={s.muted}>Приём без плана лечения (до правила «сначала план»).</span>
      )}
      {declined && (
        <Callout tone="info" title="Пациент отказался от лечения">
          Приём продолжается без лечения: оказать можно только консультацию. Отмечено в {hhmm(a.treatmentDeclinedAt!)}.
        </Callout>
      )}
      {editable && view.plan && hasUnsigned(view.plan) && !declined && (!a.emergencyReason || view.plan.items.length === 0) && (
        <Callout tone="warn" title={view.plan.items.length === 0 ? `В плане № ${view.plan.number} нет услуг` : `План № ${view.plan.number} ждёт подписи пациента`}>
          <span>
            {view.plan.items.length === 0 ? 'Внесите услуги в план, и их можно будет оказать.' : 'Неподписанные услуги оказать нельзя.'}{' '}
            <Link to={`/plans/${view.plan.id}?visit=${a.id}`}>Открыть план</Link>
          </span>
        </Callout>
      )}
      {a.postponedAt && a.status === 'in_chair' && (
        <Callout tone="warn" title={`Приём отложен в ${hhmm(a.postponedAt)}`}>
          <span>Дневник и выбранные услуги сохранены. Чтобы дописать и закрыть приём, продолжите его.</span>
          {ownVisit && can('encounter.edit') && (
            <div>
              <Button variant="primary" disabled={resume.isPending} onClick={() => resume.mutate(undefined, { onError: toast.fail })}>
                Продолжить приём
              </Button>
            </div>
          )}
        </Callout>
      )}
      {!editable && !a.postponedAt && (
        <Callout tone="info">
          {a.status === 'completed'
            ? `Приём закрыт${a.closedAt ? ` в ${hhmm(a.closedAt)}` : ''}. Исправления сохраняются новой версией, прежняя остаётся.`
            : ownVisit
              ? 'Приём ещё не начат: начните его на экране «Мои приёмы».'
              : 'Просмотр: это приём другого врача, править его может только лечащий врач.'}
        </Callout>
      )}

      <div className={s.layout}>
        <section className={s.col}>
          <Card aria-labelledby="chart-title">
            <div className={s.head}>
              <h2 id="chart-title">Зубная формула (FDI)</h2>
              <label className={s.inlineLabel}>
                Сравнить со снимком
                <select className={controlClass} value={compareId} onChange={(e) => setCompareId(e.target.value)}>
                  <option value="">не сравнивать</option>
                  {previous.map((c) => (
                    <option key={c.id} value={c.id}>
                      {formatDate(c.takenAt)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <DentalChart
              teeth={teeth}
              compareWith={compare?.teeth}
              selected={teethPicked}
              onToggle={(n) => pickTeeth(toggleTooth(teethPicked, n))}
              onClear={() => pickTeeth([])}
              marked={marked}
            />
            <span className={s.muted}>
              {current ? `Формула от ${formatDate(current.takenAt)}. ` : 'Формула ещё не заполнена. '}Выберите один или несколько зубов, чтобы поставить им диагноз. Статусы зубов меняются в плане лечения. Зелёная полоса внизу — зубы с невыполненными позициями плана.
            </span>
            {compare && <span className={s.muted}>Изменившиеся с {formatDate(compare.takenAt)} зубы обведены пунктиром.</span>}
          </Card>

          <Card aria-labelledby="svc-title">
            <div className={s.head}>
              <h2 id="svc-title">Оказанные услуги</h2>
            </div>
            {editable && paid && (
              <Callout tone="ok" title={`Оплачено в ${hhmm(a.servicesPaidAt!)}`}>
                Услуги больше не меняются. Дневник и диагноз можно дополнить до закрытия приёма. Ошибку в услугах исправляет возврат у управляющей.
              </Callout>
            )}
            {servicesOpen && (
              <div className={s.addRow}>
                <label className={s.grow}>
                  <span className="visually-hidden">Добавить услугу</span>
                  <select className={controlClass} name="visit-service" value="" onChange={(e) => addService(e.target.value)}>
                    <option value="">{planItems.length > 0 || extraConsults.length > 0 ? 'Добавить услугу из плана…' : 'В плане нет невыполненных услуг'}</option>
                    {planItems.length > 0 && (
                      <optgroup label={`План № ${view.plan!.number} «${view.plan!.title}»`}>
                        {planItems.map((i) => {
                          return (
                            <option key={i.id} value={`plan:${i.id}`} disabled={!hasIds(i) || !agreed(i)}>
                              {i.tooth ? `${i.tooth} · ` : ''}
                              {i.name} · {formatKop(i.priceKop)}
                              {!agreed(i) ? (declined ? ' — пациент отказался от лечения' : ' — ждёт подписи пациента') : !hasIds(i) ? ` — нет ИДС: ${IDS_LABEL[consentOf(i)]}` : ''}
                            </option>
                          );
                        })}
                      </optgroup>
                    )}
                    {extraConsults.length > 0 && (
                      <optgroup label="Консультация (без лечения)">
                        {extraConsults.map((x) => (
                          <option key={x.id} value={`consult:${x.id}`} disabled={!hasIds(x)}>
                            {x.name} · {formatKop(x.priceKop)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </label>
              </div>
            )}
            {servicesOpen && !declined && <span className={s.muted}>Оказывать можно только услуги, согласованные с пациентом в плане лечения.</span>}
            {servicesOpen && view.plan && !declined && (
              <details className={s.quickPlan}>
                <summary>Продолжить без лечения</summary>
                <p className={s.muted}>
                  Пациент не подписывает план или отказался от лечения сегодня. В приёме останется только консультация; план сохранится, к нему можно вернуться позже. Отметка пишется в журнал действий.
                </p>
                <Button
                  disabled={decline.isPending}
                  onClick={() =>
                    decline.mutate(undefined, {
                      onSuccess: () => toast.notify('Приём продолжается без лечения: доступна только консультация.'),
                      onError: toast.fail,
                    })
                  }
                >
                  Пациент отказался от лечения: только консультация
                </Button>
              </details>
            )}
            {shownServices.length === 0 ? (
              <span className={s.muted}>Услуг пока нет.</span>
            ) : (
              <>
                <ul className={`${s.services} no-print`}>
                  {shownServices.map((x, i) => {
                    const rowKey = 'key' in x ? x.key : (x.id ?? String(i));
                    const listId = `inc-${rowKey}`;
                    return (
                      <li key={rowKey} className={s.service}>
                        <span className={s.tooth2}>{x.tooth ?? '—'}</span>
                        <span className={s.grow}>
                          {x.name}
                          <span className={s.muted}>{x.sourceNote}</span>
                          <IncludesToggle items={x.includes} open={openIncludes.has(rowKey)} controls={listId} onToggle={() => toggleIncludes(rowKey)} serviceName={x.name} />
                          {openIncludes.has(rowKey) && <IncludesList id={listId} items={x.includes} />}
                        </span>
                        <span>× {x.qty}</span>
                        <span className={s.price}>{formatKop(x.priceKop * x.qty)}</span>
                        {servicesOpen && (
                          <Button variant="ghost" aria-label={`Убрать: ${x.name}`} onClick={() => store.setServices((keys) => keys.filter((k) => k !== rowKey))}>
                            ×
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <table className={s.printTable}>
                  <caption>Услуги приёма</caption>
                  <thead>
                    <tr>
                      <th>Зуб</th>
                      <th>Услуга</th>
                      <th>Что входит в услугу</th>
                      <th>Кол-во</th>
                      <th>Сумма</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownServices.map((x, i) => (
                      <tr key={'key' in x ? x.key : (x.id ?? i)}>
                        <td>{x.tooth ?? '—'}</td>
                        <td>{x.name}</td>
                        <td>
                          <IncludesList items={x.includes} />
                        </td>
                        <td>{x.qty}</td>
                        <td>{formatKop(x.priceKop * x.qty)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {view.plan?.items
              .filter((i) => i.state !== 'done' && !hasIds(i))
              .filter((i, idx, arr) => arr.findIndex((x) => x.serviceId === i.serviceId) === idx)
              .map((i) => (
                <Callout key={i.id} tone="danger">
                  {i.name} (план): нельзя добавить — нет ИДС на {IDS_LABEL[consentOf(i)]}. Распечатайте его в блоке «Согласия (ИДС)».
                </Callout>
              ))}
            <div className={s.total}>
              <span>
                {paid ? 'Итого, оплачено' : 'Итого'}
                {discountKop > 0 && `, скидка ${formatKop(discountKop)}`}
              </span>
              <b>{formatKop(total)}</b>
            </div>
          </Card>

          <Card aria-labelledby="ids-title" className="no-print">
            <div className={s.head}>
              <h2 id="ids-title">Согласия (ИДС)</h2>
              <Link to={`/patients/${a.patientId}?tab=docs`}>Все ИДС в документах пациента</Link>
            </div>
            <span className={s.muted}>
              Здесь только те, что нужны для этого приёма и плана. Сначала разъяснение и подпись, затем отметка.
            </span>
            <ul className={s.idsList}>
              {idsRows.map((k) => {
                const doc = coveringDoc(patient, `ids_${k}`);
                return (
                  <li key={k} className={s.idsRow}>
                    <span className={s.grow}>
                      <b>ИДС: {IDS_LABEL[k]}</b>
                    </span>
                    <Badge tone={doc?.signedAt ? 'ok' : 'danger'}>
                      {doc?.signedAt ? `Подписано ${formatDate(doc.signedAt)}` : 'Не подписано'}
                    </Badge>
                    <Button onClick={() => printIds(k)}>Печать ИДС</Button>
                    {editable && !doc?.signedAt && can('consent.ids.sign') ? (
                      <Button
                        disabled={signIds.isPending}
                        onClick={() =>
                          signIds.mutate(k, {
                            onError: toast.fail,
                            onSuccess: () => toast.notify(`ИДС на ${IDS_LABEL[k]} отмечено. Услуги этого вида можно добавить в оказанные.`),
                          })
                        }
                      >
                        Разъяснил, подписано
                      </Button>
                    ) : (
                      <span />
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        </section>

        <section className={s.col}>
          <Card aria-labelledby="diary-title">
            <div className={s.head}>
              <h2 id="diary-title">Дневник приёма</h2>
              {editable && (
                <DiaryTemplates snippets={snippets} encounter={encounter} onEdit={setEncounter} />
              )}
            </div>
            <div className={s.dx}>
              <span className={s.label} id="dx-label">
                Диагноз (МКБ-10) *
              </span>
              <div className={s.dxChips} aria-labelledby="dx-label">
                {encounter.diagnoses.map((d) => (
                  <Badge key={d.code + (d.tooth ?? '')} tone="info">
                    {d.code} {d.name}
                    {d.tooth ? ` · ${d.tooth}` : ''}
                    {editable && (
                      <button
                        type="button"
                        className={s.chipX}
                        aria-label={`Убрать диагноз ${d.code}`}
                        onClick={() => setEncounter((e) => ({ ...e, diagnoses: e.diagnoses.filter((x) => x !== d) }))}
                      >
                        ×
                      </button>
                    )}
                  </Badge>
                ))}
              </div>
              {editable && (
                <>
                  <div className={s.dxRow}>
                    <select
                      className={controlClass}
                      aria-label="Зубы для диагноза"
                      value=""
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v !== NO_TOOTH) return pickTeeth(toggleTooth(teethPicked, Number(v)));
                        setTeethPicked([]);
                        setNoTooth(true);
                      }}
                    >
                      <option value="">{noTooth ? 'Без зуба' : teethPicked.length > 0 ? teethText(teethPicked) : 'Зубы…'}</option>
                      <option value={NO_TOOTH}>Без зуба</option>
                      {[...UPPER_JAW, ...LOWER_JAW].map((n) => (
                        <option key={n} value={n}>
                          {teethPicked.includes(n) ? `✓ ${n}, убрать` : n}
                        </option>
                      ))}
                    </select>
                    <input className={controlClass} name="visit-dx" aria-label="Поиск диагноза: код или название" placeholder="Код или название, например K02 или кариес" value={dxQuery} onChange={(e) => setDxQuery(e.target.value)} />
                  </div>
                  {dxMatches.length > 0 && !toothChosen && <span className={s.needTooth}>Выберите зубы слева или на формуле. Если диагноз не про зубы, выберите «Без зуба».</span>}
                  {dxMatches.length > 0 && (
                    <ul className={s.dxList}>
                      {dxMatches.map((d) => (
                        <li key={d.code}>
                          <button
                            type="button"
                            disabled={!toothChosen}
                            onClick={() => {
                              setEncounter((e) => ({ ...e, diagnoses: addDiagnosis(e.diagnoses, d, noTooth ? [] : teethPicked) }));
                              setDxQuery('');
                            }}
                          >
                            <b>{d.code}</b> {d.name}
                            {teethPicked.length > 0 ? ` · ${teethPicked.length === 1 ? 'зуб' : 'зубы'} ${teethText(teethPicked)}` : noTooth ? ' · без зуба' : ''}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
            {FIELDS.map((f) => (
              <TextArea key={f.key} name={`visit-${f.key}`} label={f.label} rows={f.rows} value={encounter[f.key]} readOnly={!editable} onChange={(e) => setField(f.key, e.target.value)} />
            ))}
            <SelectField
              label="Повторный визит через"
              value={encounter.recallWeeks ?? ''}
              disabled={!editable}
              onChange={(e) => setEncounter((x) => ({ ...x, recallWeeks: e.target.value ? Number(e.target.value) : null }))}
              hint="Задача «позвонить» уйдёт администратору; пациенту напомним, если не запишется."
            >
              {RECALL.map((r) => (
                <option key={r.v} value={r.v}>
                  {r.label}
                </option>
              ))}
            </SelectField>
            <span className={s.muted}>
              После закрытия правки сохраняются новой версией, прежняя остаётся. Печать: медкарта 043/у, рекомендации.{' '}
              {encounter.versions > 0 && `Версий: ${encounter.versions}.`}
            </span>
            <Link to="/my-day">‹ К списку приёмов</Link>
          </Card>
        </section>
      </div>
      {editable && (
        <div className={`${s.closeBar} no-print`} role="region" aria-label="Закрытие приёма">
          {closeErrors.length > 0 && (
            <Callout tone="danger" role="alert" title="Заполните приём">
              {closeErrors.map((e) => (
                <button key={e.field} type="button" className={s.errorLink} onClick={() => focusField(e.field)}>
                  {e.text}
                </button>
              ))}
            </Callout>
          )}
          <div className={s.closeRow}>
            <span>
              Услуг: {shownServices.length} на <b>{formatKop(total)}</b>
              {paid && ', оплачено'}
            </span>
            <SaveStatus status={draftState.status} savedAt={draftState.savedAt} />
            {!paid && (
            <Button
              size="lg"
              disabled={postpone.isPending || close.isPending || !online}
              title="Сохранить всё и закончить этот приём позже"
              onClick={() =>
                postpone.mutate(undefined, {
                  onSuccess: () => {
                    toast.notify('Приём отложен. Он ждёт в «Моих приёмах».');
                    navigate('/my-day');
                  },
                  onError: toast.fail,
                })
              }
            >
              Отложить
            </Button>
            )}
            {!paid && can('payment.create') && (
              <Button variant="primary" size="lg" disabled={bill.isPending || close.isPending || !online} onClick={onPay}>
                Оплатить{total > 0 && ` · ${formatKop(total)}`}
              </Button>
            )}
            <Button variant={paid || !can('payment.create') ? 'primary' : undefined} size="lg" disabled={close.isPending || bill.isPending || !online} onClick={onClose}>
              {online ? 'Закрыть приём' : 'Нет связи, закрыть нельзя'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
