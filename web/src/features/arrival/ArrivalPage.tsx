import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { useAppointment, useDirectory, useOperationalMutation, usePatientSummary } from '../../data/queries';
import { contractErrors, type ContractForm, isMinor } from '../../domain/arrival';
import { docLabel, findDoc, idsKindsFor, IDS_LABEL } from '../../domain/consents';
import { ageOn, formatDate, hhmm } from '../../domain/time';
import { maskPhone, phoneError } from '../../domain/masks';
import type { DocumentKind, Patient, SubmissionField } from '../../domain/types';
import { Badge, Button, Callout, Card, ErrorState, LinkButton, Loading, PageHeader, PhoneField, SelectField, Steps, TextField, useToast } from '../../ui';
import s from './arrival.module.css';
import { SubmissionReview } from './SubmissionReview';

type Form = ContractForm & { phone: string; sex: Patient['sex'] };

const ARRIVAL_DOCS: { kind: DocumentKind; why: string; required: boolean }[] = [
  { kind: 'contract', why: 'Обязателен до оказания платных услуг (Правила, утв. ПП РФ № 659 от 30.05.2026)', required: true },
  { kind: 'pd_consent', why: '152-ФЗ, включая данные о здоровье', required: true },
  { kind: 'reminders_consent', why: 'Факт обращения в клинику — врачебная тайна, без согласия напоминания не отправляются', required: false },
];

export function ArrivalPage() {
  const { appointmentId = '' } = useParams();
  const { today, can } = useSession();
  // Врач и ассистент приходят сюда из своего списка приёмов и возвращаются в него.
  const back = can('doctor.day') ? { to: '/my-day', label: 'Мои приёмы' } : { to: '/schedule', label: 'Расписание' };
  const navigate = useNavigate();
  const toast = useToast();
  const appt = useAppointment(appointmentId);
  const summary = usePatientSummary(appt.data?.patientId);
  const dir = useDirectory();
  const seesContacts = can('patient.contacts.view');
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savedOnce, setSavedOnce] = useState(false);

  const patient = summary.data?.patient;
  useEffect(() => {
    if (patient && !form) {
      setForm({
        phone: maskPhone(patient.phone),
        passport: patient.passport ?? '',
        passportIssued: patient.passportIssued ?? '',
        address: patient.address ?? '',
        email: patient.email ?? '',
        inn: patient.inn ?? '',
        sex: patient.sex,
        repName: patient.representative?.fullName ?? '',
        repDoc: patient.representative?.document ?? '',
      });
      setSavedOnce(Boolean(patient.passport && patient.address));
    }
  }, [patient, form]);

  const save = useOperationalMutation((patch: Partial<Patient>) => api.updatePatient(appt.data!.patientId, patch));
  const mark = useOperationalMutation((a: { kind: DocumentKind; action: 'sign' | 'scan' }) => api.markDocument(appt.data!.patientId, a.kind, a.action));
  const review = useOperationalMutation((a: { id: string; accept: SubmissionField[]; note?: string }) => api.reviewSubmission(appt.data!.patientId, a.id, a.accept, a.note));
  const sendLink = useOperationalMutation(() => api.sendHealthFormLink(appt.data!.patientId));
  const arrive = useOperationalMutation(() => api.setStatus(appointmentId, 'arrived', appt.data!.version));

  if (appt.isLoading || summary.isLoading || dir.isLoading || !form) {
    if ((appt.error && !appt.data) || (summary.error && !summary.data)) return <ErrorState error={appt.error ?? summary.error} />;
    return <Loading />;
  }
  if (!appt.data || !patient || !dir.data) return <ErrorState error={appt.error} />;

  const a = appt.data;
  const age = ageOn(patient.birthDate, today);
  const minor = isMinor(patient.birthDate, today);
  const doctor = dir.data.employees.find((e) => e.id === a.doctorId);
  const room = dir.data.rooms.find((r) => r.id === a.roomId);
  const visitServices = dir.data.services.filter((x) => a.serviceIds.includes(x.id));
  const idsKinds = idsKindsFor(visitServices, a.firstVisit);
  const signed = (k: DocumentKind) => Boolean(findDoc(patient, k)?.signedAt);
  const dataOk = savedOnce;
  const docsOk = signed('contract') && signed('pd_consent');
  const alreadyArrived = a.status !== 'booked' && a.status !== 'confirmed';
  const healthForm = findDoc(patient, 'health_form');
  const step = !dataOk ? 0 : !docsOk ? 1 : 2;

  const validateAndSave = () => {
    const errs: Record<string, string> = contractErrors(form, minor);
    const pe = seesContacts ? phoneError(form.phone) : undefined;
    if (pe) errs.phone = pe;
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    save.mutate(
      {
        // Контакты врачу не видны, поэтому и не отправляем: пустое поле стёрло бы их в карточке.
        ...(seesContacts && { phone: form.phone, email: form.email }),
        passport: form.passport,
        passportIssued: form.passportIssued,
        address: form.address,
        inn: form.inn,
        sex: form.sex,
        representative: minor ? { fullName: form.repName, document: form.repDoc } : undefined,
      },
      {
        onSuccess: () => {
          setSavedOnce(true);
          toast.notify('Данные для договора сохранены и подставлены в шаблоны.');
        },
        onError: toast.fail,
      },
    );
  };

  const onReview = (accept: SubmissionField[], note?: string) =>
    review.mutate(
      { id: summary.data!.submission!.id, accept, note },
      {
        onSuccess: () => {
          toast.notify(accept.length > 0 ? 'Данные пациента перенесены в карточку.' : 'Данные пациента отклонены.');
          setForm(null);
        },
        onError: toast.fail,
      },
    );

  const doArrive = (withoutDocs: boolean) =>
    arrive.mutate(undefined, {
      onSuccess: () => {
        toast.notify(withoutDocs ? 'Отмечено «Пришёл». Приём заблокирован, пока нет договора и согласия на ПДн.' : 'Приход оформлен, можно начинать приём.');
        navigate(back.to);
      },
      onError: toast.fail,
    });

  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm((f) => (f ? { ...f, [k]: e.target.value } : f));

  return (
    <>
      <PageHeader
        back={back}
        title={`Оформление прихода: ${patient.lastName} ${patient.firstName} ${patient.middleName}`}
        meta={
          <>
            {a.firstVisit && <Badge tone="teal">Первый визит</Badge>}
            <span className={s.muted}>
              {hhmm(a.start)} · {room?.name} · {doctor?.shortName} · {a.title}
            </span>
          </>
        }
      />
      <Steps label="Шаги оформления" steps={['1. Данные для договора', '2. Документы и подписи', '3. Можно начинать приём']} current={step} />

      <div className={s.layout}>
        <div className={s.main}>
          {/* Форма ниже собирается заново из карточки, поэтому принятые данные видны сразу. */}
          {summary.data?.submission && <SubmissionReview key={summary.data.submission.id} patient={patient} submission={summary.data.submission} busy={review.isPending} onReview={onReview} />}
          <Card aria-labelledby="data-title">
            <div className={s.head}>
              <h2 id="data-title">1. Данные для договора</h2>
              {dataOk && <Badge tone="ok">Заполнено</Badge>}
            </div>
            <div className={s.grid}>
              <div className={s.readonly}>
                <span className={s.label}>ФИО</span>
                <span>
                  {patient.lastName} {patient.firstName} {patient.middleName}
                </span>
              </div>
              <div className={s.readonly}>
                <span className={s.label}>Дата рождения</span>
                <span>
                  {formatDate(patient.birthDate)} ({age} лет)
                </span>
              </div>
              {seesContacts && <PhoneField label="Телефон *" value={form.phone} onValue={(v) => setForm((f) => f && { ...f, phone: v })} error={errors.phone} />}
              <TextField label="Паспорт: серия и номер *" value={form.passport} onChange={set('passport')} error={errors.passport} autoComplete="off" />
              <TextField label="Кем и когда выдан *" value={form.passportIssued} onChange={set('passportIssued')} error={errors.passportIssued} autoComplete="off" />
              <TextField label="Адрес регистрации *" value={form.address} onChange={set('address')} error={errors.address} autoComplete="off" />
              {seesContacts && <TextField label="E-mail (для электронного чека)" type="email" value={form.email} onChange={set('email')} error={errors.email} />}
              <TextField label="ИНН (для справки в налоговую)" inputMode="numeric" value={form.inn} onChange={set('inn')} error={errors.inn} />
              <SelectField label="Пол *" value={form.sex} onChange={set('sex')} error={errors.sex}>
                <option value="">Не указан</option>
                <option value="Ж">Женский</option>
                <option value="М">Мужской</option>
              </SelectField>
            </div>
            {minor ? (
              <Callout tone="warn" title="Пациенту меньше 18 лет: нужен законный представитель">
                <div className={s.grid}>
                  <TextField label="ФИО представителя *" value={form.repName} onChange={set('repName')} error={errors.repName} />
                  <TextField label="Документ представителя *" value={form.repDoc} onChange={set('repDoc')} error={errors.repDoc} />
                </div>
                <span>{age >= 15 ? 'С 15 лет пациент сам подписывает ИДС; договор может подписать представитель.' : 'Договор и ИДС подписывает представитель.'}</span>
              </Callout>
            ) : (
              <span className={s.muted}>Пациенту {age} лет.</span>
            )}
            {!seesContacts && <span className={s.muted}>Телефон и почта врачу не показываются. Исправить их может управляющая.</span>}
            <div>
              <Button onClick={validateAndSave} disabled={save.isPending}>
                Сохранить данные
              </Button>
            </div>
          </Card>

          <Card aria-labelledby="docs-title">
            <div className={s.head}>
              <h2 id="docs-title">2. Документы и подписи</h2>
              <Button disabled title="Нужны шаблоны документов от юриста, срок 20.01">
                Печать пакета · скоро
              </Button>
            </div>
            {!dataOk && <span className={s.muted}>Сначала сохраните данные: они подставляются в договор.</span>}
            <ul className={s.docs}>
              {ARRIVAL_DOCS.map((d) => {
                const found = findDoc(patient, d.kind);
                // Согласие отозвано: чтобы напоминания вернулись, пациент подписывает его заново.
                const doc = d.kind === 'reminders_consent' && !patient.reminderChannel ? undefined : found;
                return (
                  <li key={d.kind} className={s.doc}>
                    <span className={s.docName}>
                      <b>{docLabel(d.kind)}</b>
                      <span className={s.muted}>{d.why}</span>
                    </span>
                    <Badge tone={d.required ? 'danger' : 'neutral'}>{d.required ? 'Обязательно' : 'По желанию'}</Badge>
                    <Badge tone={doc?.signedAt ? 'ok' : d.required ? 'danger' : 'neutral'}>
                      {doc?.signedAt ? `Подписан${doc.scanAttached ? ', скан' : ''}` : 'Не подписан'}
                    </Badge>
                    {!doc?.signedAt ? (
                      <Button disabled={!dataOk || mark.isPending} onClick={() => mark.mutate({ kind: d.kind, action: 'sign' }, { onError: toast.fail })}>
                        Отметить подписание
                      </Button>
                    ) : !doc.scanAttached ? (
                      <Button variant="ghost" disabled={mark.isPending} onClick={() => mark.mutate({ kind: d.kind, action: 'scan' }, { onError: toast.fail })}>
                        Приложить скан
                      </Button>
                    ) : (
                      <span />
                    )}
                  </li>
                );
              })}
              {idsKinds.map((k) => {
                const ok = Boolean(findDoc(patient, `ids_${k}`)?.signedAt);
                return (
                  <li key={k} className={s.doc}>
                    <span className={s.docName}>
                      <b>ИДС: {IDS_LABEL[k]}</b>
                      <span className={s.muted}>Подписывается у врача после разъяснения (ст. 20 323-ФЗ). Отметку ставит врач.</span>
                    </span>
                    <Badge tone="danger">Обязательно</Badge>
                    <Badge tone={ok ? 'ok' : 'neutral'}>{ok ? 'Подписано' : 'У врача'}</Badge>
                    <span />
                  </li>
                );
              })}
              <li className={s.doc}>
                <span className={s.docName}>
                  <b>Анкета здоровья</b>
                  <span className={s.muted}>
                    Пациент заполняет сам в киоске, приложении или по ссылке либо врач вместе с пациентом на приёме.
                  </span>
                </span>
                <Badge>До осмотра</Badge>
                <Badge tone={healthForm?.signedAt ? 'ok' : 'neutral'}>{healthForm?.signedAt ? `Заполнена ${formatDate(healthForm.signedAt)}` : 'Не заполнена'}</Badge>
                {!healthForm?.signedAt && patient.reminderChannel ? (
                  <Button
                    variant="ghost"
                    disabled={sendLink.isPending}
                    onClick={() =>
                      sendLink.mutate(undefined, {
                        onSuccess: () => toast.notify('Ссылка на анкету отправлена. Если пациент не успеет, анкету заполнит врач.'),
                        onError: toast.fail,
                      })
                    }
                  >
                    Отправить ссылку
                  </Button>
                ) : (
                  <span />
                )}
              </li>
            </ul>
            <span className={s.muted}>
              Напоминания уходят по SMS и только с подписанным согласием. Пациент может отказаться в любой момент: ответить «СТОП» или сказать сотруднику клиники.
            </span>
          </Card>
        </div>

        <aside className={s.aside}>
          <Card accent aria-labelledby="gate-title">
            <h2 id="gate-title">3. Можно ли начинать приём</h2>
            <ul className={s.gate}>
              <li>
                <span>Данные для договора</span>
                <Badge tone={dataOk ? 'ok' : 'danger'}>{dataOk ? 'Есть' : 'Нет'}</Badge>
              </li>
              <li>
                <span>Договор</span>
                <Badge tone={signed('contract') ? 'ok' : 'danger'}>{signed('contract') ? 'Есть' : 'Нет'}</Badge>
              </li>
              <li>
                <span>Согласие на ПДн</span>
                <Badge tone={signed('pd_consent') ? 'ok' : 'danger'}>{signed('pd_consent') ? 'Есть' : 'Нет'}</Badge>
              </li>
              {idsKinds.map((k) => (
                <li key={k}>
                  <span>ИДС: {IDS_LABEL[k]}</span>
                  <Badge tone={signed(`ids_${k}`) ? 'ok' : 'info'}>{signed(`ids_${k}`) ? 'Есть' : 'Подпишет у врача'}</Badge>
                </li>
              ))}
            </ul>
            {alreadyArrived ? (
              <>
                {docsOk && dataOk ? (
                  <Callout tone="ok">Пациент отмечен, документы оформлены.</Callout>
                ) : (
                  <Callout tone="danger">Пациент отмечен. Без договора и согласия на ПДн врач не сможет начать приём.</Callout>
                )}
                <LinkButton to={back.to} variant="primary" size="lg" block>
                  {docsOk && dataOk ? 'Готово' : 'Вернуться без документов'}
                </LinkButton>
              </>
            ) : (
              <>
                {!docsOk && <Callout tone="danger">Без договора и согласия на ПДн врач не сможет начать приём.</Callout>}
                <Button variant="primary" size="lg" block disabled={!docsOk || !dataOk || arrive.isPending} onClick={() => doArrive(false)}>
                  Пришёл, документы оформлены
                </Button>
                {!docsOk && (
                  <Button block disabled={arrive.isPending} onClick={() => doArrive(true)}>
                    Отметить «Пришёл» без документов
                  </Button>
                )}
                <span className={s.muted}>Отметка «Пришёл» нужна для статистики даже без подписей, но приём будет заблокирован, пока нет обязательных документов.</span>
              </>
            )}
          </Card>
          <Card>
            <b>Повторный визит</b>
            <span className={s.muted}>
              Если у пациента есть все документы, этот экран не открывается: «Пришёл» ставится одной кнопкой в расписании. Если план переходит к новому виду лечения, врач возьмёт новое ИДС.
            </span>
            <b>Сканы</b>
            <span className={s.muted}>Подпись отмечается сразу, скан можно приложить до конца дня. Документы без скана попадут в список на закрытии смены.</span>
          </Card>
        </aside>
      </div>
    </>
  );
}
