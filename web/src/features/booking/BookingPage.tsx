import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { ApiError, RESCHEDULE_REASONS } from '../../data/contract';
import { useAppointment, useDay, useDirectory, useOperationalMutation, usePatients, usePatientSummary, usePlansOf, useWaitlist } from '../../data/queries';
import { checkBirthDate, phoneError } from '../../domain/masks';
import { renderScript } from '../../domain/script';
import type { ComplaintUrgency } from '../../domain/types';
import { formatKop } from '../../domain/money';
import { checkSlot, nextFreeSlots } from '../../domain/schedule';
import { clinicIso, clinicParts, durationMin, formatDate, formatDay, formatDayMonth, hhmm } from '../../domain/time';
import {
  Badge,
  Button,
  Callout,
  Card,
  DoctorName,
  ErrorState,
  experienceText,
  MarkerChips,
  MaskedDateField,
  Modal,
  PhoneField,
  TextArea,
  Loading,
  PageHeader,
  Segmented,
  SelectField,
  Steps,
  TextField,
  useDebounced,
  useToast,
} from '../../ui';
import s from './booking.module.css';
import { HealthBanner } from '../shared/HealthBanner';

const DURATIONS = ['15', '30', '45', '60', '90', 'other'] as const;
const SOURCES = ['Звонок', 'Сайт', 'Мобильное приложение', 'Лично'] as const;
const TIMES: number[] = [];
for (let m = 9 * 60; m < 22 * 60; m += 15) TIMES.push(m);

export function BookingPage() {
  const { today, can } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const rescheduleId = params.get('reschedule') ?? '';
  const original = useAppointment(rescheduleId);
  const dir = useDirectory();

  const initialStart = params.get('start');
  const [date, setDate] = useState(initialStart ? clinicParts(initialStart).date : (params.get('date') ?? today));
  const [minute, setMinute] = useState(initialStart ? clinicParts(initialStart).minuteOfDay : 17 * 60);
  const [roomId, setRoomId] = useState(params.get('room') ?? 'r2');
  const [patientId, setPatientId] = useState(params.get('patient') ?? '');
  const [serviceKey, setServiceKey] = useState('');
  const [dur, setDur] = useState<(typeof DURATIONS)[number]>('30');
  const [customDur, setCustomDur] = useState('120');
  const [source, setSource] = useState<(typeof SOURCES)[number]>('Звонок');
  const [submitted, setSubmitted] = useState(false);
  const [moveReason, setMoveReason] = useState('');
  const waitlistId = params.get('waitlist') ?? '';
  const waitlist = useWaitlist(Boolean(waitlistId));
  const fromWaitlist = waitlist.data?.find((w) => w.id === waitlistId);
  const [complaint, setComplaint] = useState('');
  // Срочность в форме записи не спрашиваем; если запись из листа ожидания с острой болью — отметка сохраняется.
  const urgency: ComplaintUrgency = fromWaitlist?.urgency ?? 'routine';
  const [script, setScript] = useState<{ appointmentId: string; lines: string[]; version: number } | null>(null);
  const [scriptRead, setScriptRead] = useState(false);

  // Из листа ожидания: пациент и жалоба уже известны.
  useEffect(() => {
    if (!fromWaitlist) return;
    setPatientId(fromWaitlist.patientId);
    if (fromWaitlist.complaint) setComplaint(fromWaitlist.complaint);
  }, [fromWaitlist]);

  // Перенос: подставляем всё из исходной записи один раз.
  useEffect(() => {
    if (!original.data) return;
    const a = original.data;
    setPatientId(a.patientId);
    setDate(clinicParts(a.start).date);
    setMinute(clinicParts(a.start).minuteOfDay);
    setRoomId(a.roomId);
    setServiceKey(a.serviceIds[0] ? `svc:${a.serviceIds[0]}` : '');
    const d = String(durationMin(a.start, a.end));
    if ((DURATIONS as readonly string[]).includes(d)) setDur(d as (typeof DURATIONS)[number]);
    else {
      setDur('other');
      setCustomDur(d);
    }
  }, [original.data]);

  // Esc — отмена, как обещает подсказка в макете.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      // В открытом списке или поле Esc принадлежит контролу, а не форме.
      if (script) return; // Окно с текстом для оператора закрывается только отметкой.
      if (e.key === 'Escape' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName)) navigate(`/schedule?date=${date}`);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, date, script]);

  const day = useDay(date);
  const summary = usePatientSummary(patientId || undefined);
  const plans = usePlansOf(patientId, Boolean(patientId) && can('plan.view'));

  const durationMinutes = dur === 'other' ? Math.max(5, Number(customDur) || 0) : Number(dur);
  const start = clinicIso(date, minute);

  const services = dir.data?.services ?? [];
  // ПЛН-05: у пациента может быть несколько лечений — позиции каждого плана своей группой.
  const activePlans = (plans.data ?? []).filter((p) => ['draft', 'agreed', 'in_progress'].includes(p.status));
  const planItems = activePlans.flatMap((p) => p.items.filter((i) => i.state === 'planned'));
  const planOfItem = (itemId: string) => activePlans.find((p) => p.items.some((i) => i.id === itemId));

  const chosen = useMemo(() => {
    if (serviceKey.startsWith('plan:')) {
      const item = planItems.find((i) => i.id === serviceKey.slice(5));
      return item ? { serviceId: item.serviceId, title: `${item.name} ${item.tooth}`.trim() } : undefined;
    }
    const svc = services.find((x) => `svc:${x.id}` === serviceKey);
    return svc ? { serviceId: svc.id, title: svc.name } : undefined;
  }, [serviceKey, planItems, services]);

  const onServiceChange = (key: string) => {
    setServiceKey(key);
    const svcId = key.startsWith('plan:') ? planItems.find((i) => i.id === key.slice(5))?.serviceId : key.slice(4);
    const svc = services.find((x) => x.id === svcId);
    if (svc && svc.durationMin > 0) {
      const d = String(svc.durationMin);
      if ((DURATIONS as readonly string[]).includes(d)) setDur(d as (typeof DURATIONS)[number]);
      else {
        setDur('other');
        setCustomDur(d);
      }
    }
  };

  const check = day.data
    ? checkSlot({ roomId, start, durationMin: durationMinutes, ignoreAppointmentId: rescheduleId || undefined }, day.data.appointments, day.data.shifts, day.data.blocks)
    : undefined;
  const shift = check?.shift;
  const doctor = dir.data?.employees.find((e) => e.id === shift?.doctorId);
  const suggestions =
    check && check.problems.length > 0 && shift && day.data
      ? nextFreeSlots(shift.doctorId, start, durationMinutes, day.data.appointments.filter((a) => a.id !== rescheduleId), day.data.shifts, day.data.blocks)
      : [];
  const minutesLeft = shift ? durationMin(start, shift.end) : 0;

  const create = useOperationalMutation(api.createAppointment);
  const ack = useOperationalMutation((a: { appointmentId: string; version: number }) => api.acknowledgeScript(a.appointmentId, a.version));
  const move = useOperationalMutation((a: { version: number }) => api.reschedule(rescheduleId, roomId, start, durationMinutes, a.version, moveReason));

  const problems = [
    !patientId && 'Выберите пациента или создайте нового.',
    !chosen && !rescheduleId && 'Выберите услугу.',
    rescheduleId && !moveReason && 'Укажите причину переноса.',
    ...(check?.problems.map((p) => p.message) ?? []),
  ].filter(Boolean) as string[];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (problems.length > 0) return;
    // Замечание 7: после «Записать» — обязательный текст для оператора.
    const showScript = (appointmentId: string, firstVisit: boolean) => {
      const tpl = dir.data!.bookingScript;
      const svc = services.find((x) => x.id === (chosen?.serviceId ?? original.data?.serviceIds[0]));
      const planPrice = serviceKey.startsWith('plan:') ? planItems.find((i) => i.id === serviceKey.slice(5))?.priceKop : undefined;
      const price = planPrice ?? svc?.priceKop;
      setScriptRead(false);
      setScript({
        appointmentId,
        version: tpl.version,
        lines: renderScript(tpl, {
          doctor: doctor?.fullName ?? '—',
          specialty: doctor?.specialty ?? '',
          date: formatDayMonth(date),
          time: hhmm(start),
          address: dir.data!.clinicAddress,
          price: price !== undefined ? formatKop(price) : 'по прейскуранту',
          firstVisit,
        }),
      });
    };
    if (rescheduleId && original.data) {
      move.mutate({ version: original.data.version }, { onSuccess: () => showScript(rescheduleId, original.data!.firstVisit), onError: toast.fail });
      return;
    }
    create.mutate(
      {
        patientId,
        roomId,
        start,
        durationMin: durationMinutes,
        serviceIds: [chosen!.serviceId],
        title: chosen!.title,
        source,
        complaint: complaint.trim() ? { text: complaint, urgency } : undefined,
        waitlistId: fromWaitlist?.id,
        planId: serviceKey.startsWith('plan:') ? planOfItem(serviceKey.slice(5))?.id : undefined,
      },
      { onSuccess: (a) => showScript(a.id, a.firstVisit), onError: toast.fail },
    );
  };

  const finish = () => {
    if (!script) return;
    ack.mutate(
      { appointmentId: script.appointmentId, version: script.version },
      {
        onSuccess: () => {
          toast.notify(rescheduleId ? 'Запись перенесена.' : 'Пациент записан. SMS-подтверждение уйдёт, если есть согласие на напоминания.');
          setScript(null);
          navigate(`/schedule?date=${date}`);
        },
        onError: toast.fail,
      },
    );
  };

  if (dir.isLoading || (rescheduleId && original.isLoading)) return <Loading />;
  if (dir.error || !dir.data) return <ErrorState error={dir.error} />;

  const step = !patientId ? 1 : !(chosen || rescheduleId) ? 2 : 3;

  return (
    <form onSubmit={submit} className={s.page} noValidate>
      <PageHeader
        back={{ to: `/schedule?date=${date}`, label: 'Расписание' }}
        title={rescheduleId ? 'Перенос записи' : 'Новая запись'}
        meta={<span className={s.muted}>Enter — записать, Esc — отмена</span>}
      />
      <Steps label="Шаги записи" steps={['1. Слот', '2. Пациент', '3. Услуга и длительность']} current={step} />

      <div className={s.layout}>
        <div className={s.main}>
          <Card aria-labelledby="slot-title">
            <h2 id="slot-title">Слот</h2>
            <div className={s.slotGrid}>
              <TextField label="Дата" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
              <SelectField label="Время" value={minute} onChange={(e) => setMinute(Number(e.target.value))}>
                {TIMES.map((m) => (
                  <option key={m} value={m}>
                    {`${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Кабинет" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
                {dir.data.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </SelectField>
              <div className={s.readonly}>
                <span className={s.label}>Врач по графику</span>
                <span className={s.value}>
                  {doctor ? (
                    <>
                      <DoctorName doctor={doctor} today={today} /> · {doctor.specialty}, {experienceText(doctor.practiceSince, today)}
                    </>
                  ) : (
                    'Нет смены'
                  )}
                </span>
              </div>
            </div>
            <span className={s.muted}>{formatDay(date)}</span>
            {fromWaitlist && (
              <Callout tone="info" title="Запись из листа ожидания">
                <span>
                  Нужен: {fromWaitlist.specialty}
                  {fromWaitlist.doctorName ? `, врач ${fromWaitlist.doctorName}` : ', любой врач специализации'} · с {formatDate(fromWaitlist.periodFrom)} по{' '}
                  {formatDate(fromWaitlist.periodTo)}
                  {fromWaitlist.note ? ` · ${fromWaitlist.note}` : ''}
                </span>
                {doctor && (doctor.specialty !== fromWaitlist.specialty || (fromWaitlist.doctorId && doctor.id !== fromWaitlist.doctorId)) && (
                  <span>
                    <b>В выбранном слоте другой врач.</b> Выберите кабинет и время смены нужного врача.
                  </span>
                )}
              </Callout>
            )}
          </Card>

          {!rescheduleId ? (
            <PatientPicker selectedId={patientId} onSelect={setPatientId} />
          ) : (
            <Card>
              <h2>Пациент</h2>
              <p>{original.data?.patientFullName}</p>
              <SelectField label="Причина переноса *" value={moveReason} onChange={(e) => setMoveReason(e.target.value)} hint="Сохраняется в истории визита (РАС-06).">
                <option value="">— выберите —</option>
                {RESCHEDULE_REASONS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </SelectField>
            </Card>
          )}

          <Card aria-labelledby="svc-title">
            <h2 id="svc-title">Услуга и длительность</h2>
            <SelectField
              label="Услуга из прейскуранта или плана лечения"
              value={serviceKey}
              onChange={(e) => onServiceChange(e.target.value)}
              disabled={Boolean(rescheduleId)}
              hint="Длительность подставится сама, её можно поправить."
            >
              <option value="">— выберите —</option>
              {activePlans
                .filter((p) => p.items.some((i) => i.state === 'planned'))
                .map((p) => (
                  <optgroup key={p.id} label={`План № ${p.number} · ${p.title}`}>
                    {p.items
                      .filter((i) => i.state === 'planned')
                      .map((i) => (
                        <option key={i.id} value={`plan:${i.id}`}>
                          {i.tooth} · {i.name} · {formatKop(i.priceKop)} (цена плана)
                        </option>
                      ))}
                  </optgroup>
                ))}
              <optgroup label="Прейскурант">
                {services
                  .filter((x) => x.durationMin > 0)
                  .map((x) => (
                    <option key={x.id} value={`svc:${x.id}`}>
                      {x.name} · {x.durationMin} мин · {formatKop(x.priceKop)}
                    </option>
                  ))}
              </optgroup>
            </SelectField>
            <div className={s.durRow}>
              <Segmented
                legend="Длительность"
                value={dur}
                onChange={setDur}
                options={DURATIONS.map((d) => ({ value: d, label: d === 'other' ? 'Другая' : `${d} мин` }))}
              />
              {dur === 'other' && (
                <TextField label="Минут" type="number" min={5} step={5} value={customDur} onChange={(e) => setCustomDur(e.target.value)} className={s.customDur} />
              )}
            </div>
            {shift && minutesLeft > 0 && (
              <span className={s.muted}>
                До конца смены врача от {hhmm(start)} остаётся {Math.floor(minutesLeft / 60)} ч {minutesLeft % 60} мин. Визит за конец смены система не запишет.
              </span>
            )}
            {!rescheduleId && <Segmented legend="Источник обращения" value={source} onChange={setSource} options={SOURCES.map((x) => ({ value: x, label: x }))} />}
            {!rescheduleId && (
              <TextArea
                label="Жалоба со слов пациента"
                rows={2}
                value={complaint}
                onChange={(e) => setComplaint(e.target.value)}
                placeholder="Например: болит зуб справа внизу, ночью"
                hint="Необязательно. Врач увидит её в дневнике приёма; жалоба закроется вместе с приёмом."
              />
            )}
            {check && check.problems.length > 0 && (
              <Callout tone="danger" role="alert" title="Так записать нельзя">
                {check.problems.map((p) => (
                  <span key={p.code}>{p.message}</span>
                ))}
                {suggestions.length > 0 ? (
                  <span className={s.suggest}>
                    Ближайшие свободные {durationMinutes} мин у врача:
                    {suggestions.map((x) => (
                      <Button
                        key={x.start}
                        onClick={() => {
                          setMinute(clinicParts(x.start).minuteOfDay);
                          setRoomId(x.roomId);
                        }}
                      >
                        {hhmm(x.start)}
                      </Button>
                    ))}
                  </span>
                ) : (
                  shift && <span>В этот день у врача нет подходящего окна. Выберите другой день.</span>
                )}
              </Callout>
            )}
          </Card>
        </div>

        <aside className={s.aside}>
          <Card accent aria-labelledby="sum-title">
            <h2 id="sum-title">Итог записи</h2>
            <p>
              {summary.data ? `${summary.data.patient.lastName} ${summary.data.patient.firstName[0]}. ${summary.data.patient.middleName[0] ?? ''}.` : 'Пациент не выбран'} ·{' '}
              {dir.data.rooms.find((r) => r.id === roomId)?.name} · {doctor?.shortName ?? '—'}
              <br />
              {formatDayMonth(date)}, {hhmm(start)}–{hhmm(clinicIso(date, minute + durationMinutes))}
              {chosen && (
                <>
                  <br />
                  {chosen.title}
                </>
              )}
            </p>
            <span className={s.muted}>
              {summary.data?.patient.reminderChannel
                ? 'Пациенту уйдёт подтверждение записи. Напоминания — по согласию из карточки.'
                : 'Согласия на напоминания нет: SMS не уйдёт. Сообщите пациенту время сами.'}
            </span>
            {submitted && problems.length > 0 && (
              <Callout tone="danger" role="alert">
                {problems.map((p) => (
                  <span key={p}>{p}</span>
                ))}
              </Callout>
            )}
            <Button type="submit" variant="primary" size="lg" block disabled={create.isPending || move.isPending}>
              {rescheduleId ? 'Перенести (Enter)' : 'Записать (Enter)'}
            </Button>
            <Button block onClick={() => navigate(`/schedule?date=${date}`)}>
              Отмена (Esc)
            </Button>
          </Card>
          {summary.data && <PatientBrief patientId={patientId} />}
        </aside>
      </div>
      <Modal open={Boolean(script)} blocking title="Скажите пациенту">
        <p className={s.muted}>Прочитайте текст пациенту полностью. Окно закроется только после отметки — она сохраняется в журнале действий.</p>
        <div className={s.script} aria-live="polite">
          {script?.lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
        <label className={s.scriptCheck}>
          <input type="checkbox" checked={scriptRead} onChange={(e) => setScriptRead(e.target.checked)} />
          Я озвучил(а) пациенту этот текст
        </label>
        <Button variant="primary" size="lg" disabled={!scriptRead || ack.isPending} onClick={finish}>
          Готово
        </Button>
      </Modal>
    </form>
  );
}

function PatientBrief({ patientId }: { patientId: string }) {
  const { data } = usePatientSummary(patientId);
  const markerDefs = useDirectory().data?.markers ?? [];
  if (!data) return null;
  return (
    <Card aria-label="Сводка по пациенту">
      <h2>Что важно знать</h2>
      <HealthBanner patientId={patientId} hasAlert={data.hasMedicalAlert} alerts={data.patient.medicalAlerts} />
      <MarkerChips codes={data.markers.filter((m) => m !== 'medical')} defs={markerDefs} />
      {data.patient.complaints
        .filter((c) => c.status === 'active')
        .map((c) => (
          <Callout key={c.id} tone={c.urgency === 'acute' ? 'danger' : 'warn'} title={c.urgency === 'acute' ? 'Острая боль' : 'Активная жалоба'}>
            <span>
              {c.text} · {formatDate(c.createdAt)}
            </span>
          </Callout>
        ))}
      <div className={s.badges}>
        {data.debtKop > 0 && <Badge tone="warn">Долг {formatKop(data.debtKop)}</Badge>}
        {data.advanceKop > 0 && <Badge tone="teal">Аванс {formatKop(data.advanceKop)}</Badge>}
        {data.activePlans.map((pl) => (
          <Badge key={pl.id} tone="info">
            План № {pl.number} «{pl.title}»: {pl.doneCount} из {pl.itemCount}
          </Badge>
        ))}
        {data.debtKop === 0 && data.advanceKop === 0 && data.activePlans.length === 0 && <span className={s.muted}>Долгов и незавершённых лечений нет.</span>}
      </div>
      {data.upcoming.length > 0 ? (
        <Callout tone="warn" title="Уже записан">
          {data.upcoming.map((a) => (
            <span key={a.id}>
              {formatDayMonth(a.start)}, {hhmm(a.start)} · {a.title}
            </span>
          ))}
        </Callout>
      ) : (
        <span className={s.muted}>Будущих визитов нет.</span>
      )}
    </Card>
  );
}

function PatientPicker({ selectedId, onSelect }: { selectedId: string; onSelect: (id: string) => void }) {
  const toast = useToast();
  const { today } = useSession();
  const markerDefs = useDirectory().data?.markers ?? [];
  const [q, setQ] = useState('');
  const results = usePatients(useDebounced(q));
  const [form, setForm] = useState({ lastName: '', firstName: '', middleName: '', phone: '', birth: '' });
  const [formOpen, setFormOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dup, setDup] = useState<{ patientId: string; name: string; birthDate: string } | null>(null);
  const createPatient = useOperationalMutation(api.createPatient);

  const save = (force = false) => {
    const birth = checkBirthDate(form.birth, today);
    const birthDate = 'iso' in birth ? birth.iso : null;
    const errs: Record<string, string> = {};
    if (!form.lastName.trim()) errs.lastName = 'Укажите фамилию';
    if (!form.firstName.trim()) errs.firstName = 'Укажите имя';
    const pe = phoneError(form.phone);
    if (pe) errs.phone = pe;
    if ('error' in birth) errs.birth = birth.error;
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    createPatient.mutate(
      { lastName: form.lastName.trim(), firstName: form.firstName.trim(), middleName: form.middleName.trim(), phone: form.phone.trim(), birthDate: birthDate!, force },
      {
        onSuccess: (p) => {
          onSelect(p.id);
          setFormOpen(false);
          setDup(null);
          toast.notify('Карточка создана. Паспорт и остальные данные — при первом визите.');
        },
        onError: (e) => {
          if (e instanceof ApiError && e.code === 'POSSIBLE_DUPLICATE') setDup(e.details as typeof dup);
          else toast.fail(e);
        },
      },
    );
  };

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Card aria-labelledby="patient-title">
      <h2 id="patient-title">Пациент</h2>
      <TextField
        label="Поиск по части ФИО или телефона"
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Например: 000-77 или Ковал"
        autoFocus
      />
      <div role="radiogroup" aria-label="Найденные пациенты" className={s.results}>
        {(results.data ?? []).slice(0, q ? 8 : 0).map((p) => (
          <label key={p.id} className={`${s.result} ${selectedId === p.id ? s.resultSelected : ''}`}>
            <input type="radio" name="patient" checked={selectedId === p.id} onChange={() => onSelect(p.id)} className="visually-hidden" />
            <span className={s.resultName}>{p.fullName}</span>
            <span>{p.phone}</span>
            <span>{formatDate(p.birthDate)}</span>
            <MarkerChips codes={p.markers.filter((m) => m !== 'debt')} defs={markerDefs} max={4} compact />
            {p.debtKop > 0 && <Badge tone="warn">Долг {formatKop(p.debtKop)}</Badge>}
            {p.advanceKop > 0 && <Badge tone="teal">Аванс {formatKop(p.advanceKop)}</Badge>}
          </label>
        ))}
        {q && results.data?.length === 0 && <span className={s.muted}>Никого не нашли. Создайте нового пациента ниже.</span>}
      </div>

      <details open={formOpen} onToggle={(e) => setFormOpen((e.target as HTMLDetailsElement).open)} className={s.newPatient}>
        <summary>+ Новый пациент</summary>
        <div className={s.newGrid}>
          <TextField label="Фамилия *" value={form.lastName} onChange={set('lastName')} error={errors.lastName} autoComplete="off" />
          <TextField label="Имя *" value={form.firstName} onChange={set('firstName')} error={errors.firstName} autoComplete="off" />
          <TextField label="Отчество" value={form.middleName} onChange={set('middleName')} autoComplete="off" />
          <PhoneField label="Телефон *" value={form.phone} onValue={(v) => setForm((f) => ({ ...f, phone: v }))} error={errors.phone} />
          <MaskedDateField label="Дата рождения *" value={form.birth} onValue={(v) => setForm((f) => ({ ...f, birth: v }))} error={errors.birth} />
        </div>
        {dup && (
          <Callout tone="warn" role="alert" title="Возможный дубль">
            <span>
              Этот телефон уже есть у пациента <b>{dup.name}, {dup.birthDate}</b>.
            </span>
            <span className={s.dupActions}>
              <Button
                onClick={() => {
                  onSelect(dup.patientId);
                  setDup(null);
                  setFormOpen(false);
                }}
              >
                Выбрать этого пациента
              </Button>
              <Button variant="ghost" onClick={() => save(true)}>
                Всё равно создать нового
              </Button>
            </span>
          </Callout>
        )}
        <div className={s.newActions}>
          <Button onClick={() => save(false)} disabled={createPatient.isPending}>
            Создать карточку
          </Button>
          <span className={s.muted}>Паспорт, адрес, ИНН заполняются при первом визите.</span>
        </div>
      </details>
    </Card>
  );
}
