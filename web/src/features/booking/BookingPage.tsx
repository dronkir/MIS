import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { fatal, useOnline } from '../../data/connection';
import { useAppointment, useDay, useDirectory, useFreeDays, useOperationalMutation, usePatientSummary, usePlansOf, useWaitlist } from '../../data/queries';
import { renderScript } from '../../domain/script';
import { formatKop } from '../../domain/money';
import { checkSlot, nextFreeSlots, PAST_DATE_TEXT, type FreeSlot } from '../../domain/schedule';
import { OTHER_CATEGORY, specialtyFor } from '../../domain/services';
import { addDays, clinicIso, clinicParts, durationMin, formatDate, formatDay, formatDayMonth, hhmm } from '../../domain/time';
import {
  Button,
  Callout,
  Card,
  DoctorName,
  ErrorState,
  experienceText,
  TextArea,
  Loading,
  PageHeader,
  Segmented,
  SelectField,
  Steps,
  TextField,
  useToast,
} from '../../ui';
import s from './booking.module.css';
import { PatientBrief, PatientPicker } from './PatientPicker';
import { ScriptModal } from './ScriptModal';
import { ServicePicker, type ServiceOption } from './ServicePicker';
import { SlotSearch } from './SlotSearch';

const DURATIONS = ['15', '30', '45', '60', '90', 'other'] as const;
const TIMES: number[] = [];
for (let m = 9 * 60; m < 22 * 60; m += 15) TIMES.push(m);

export function BookingPage() {
  const { today, can } = useSession();
  const online = useOnline();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const rescheduleId = params.get('reschedule') ?? '';
  const original = useAppointment(rescheduleId, Boolean(rescheduleId));
  const dir = useDirectory();

  const initialStart = params.get('start');
  const [date, setDate] = useState(initialStart ? clinicParts(initialStart).date : (params.get('date') ?? today));
  /** null — время ещё не выбрано. Подставлять что-либо нельзя: запись легко уйдёт на случайный слот. */
  const [minute, setMinute] = useState<number | null>(initialStart ? clinicParts(initialStart).minuteOfDay : null);
  const [roomId, setRoomId] = useState(params.get('room') ?? '');
  const [searching, setSearching] = useState(!initialStart && !rescheduleId);
  const [patientId, setPatientId] = useState(params.get('patient') ?? '');
  const [serviceKey, setServiceKey] = useState('');
  const [dur, setDur] = useState<(typeof DURATIONS)[number]>('30');
  const [customDur, setCustomDur] = useState('120');
  const [pickedSource, setSource] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [moveReason, setMoveReason] = useState('');
  const waitlistId = params.get('waitlist') ?? '';
  const waitlist = useWaitlist(Boolean(waitlistId));
  const fromWaitlist = waitlist.data?.find((w) => w.id === waitlistId);
  const [complaint, setComplaint] = useState('');
  const [script, setScript] = useState<{ appointmentId: string; lines: string[]; version: number } | null>(null);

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
  const picked = minute !== null && Boolean(roomId);
  const start = clinicIso(date, minute ?? 0);

  const services = dir.data?.services ?? [];
  const source = pickedSource || (dir.data?.leadSources[0] ?? '');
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

  const past = date < today;
  const check = picked && day.data && !script
    ? checkSlot({ roomId, start, durationMin: durationMinutes, ignoreAppointmentId: rescheduleId || undefined }, day.data.appointments, day.data.shifts, day.data.blocks)
    : undefined;
  const shift = check?.shift;
  const doctor = dir.data?.employees.find((e) => e.id === shift?.doctorId);
  const suggestions =
    !past && check && check.problems.length > 0 && shift && day.data
      ? nextFreeSlots(shift.doctorId, start, durationMinutes, day.data.appointments.filter((a) => a.id !== rescheduleId), day.data.shifts, day.data.blocks)
      : [];
  const service = services.find((x) => x.id === chosen?.serviceId);
  const needed = service ? specialtyFor(service) : '';
  // При переносе к тому же врачу спрашивать не о чем: к нему уже записали.
  const mismatch = Boolean(doctor && needed && doctor.specialty !== needed && doctor.id !== original.data?.doctorId);
  const pairKey = `${service?.id}:${doctor?.id}`;
  const [agreedPair, setAgreedPair] = useState('');
  const others = useFreeDays({ from: past ? today : date, to: addDays(past ? today : date, 30), durationMin: durationMinutes, specialty: needed }, mismatch && durationMinutes % 5 === 0);
  const nearest = (others.data ?? []).filter((d) => d.slots.length > 0).slice(0, 3);
  const takeSlot = (x: FreeSlot) => {
    const p = clinicParts(x.start);
    setDate(p.date);
    setMinute(p.minuteOfDay);
    setRoomId(x.roomId);
    setSearching(false);
  };
  const minutesLeft = shift ? durationMin(start, shift.end) : 0;

  const create = useOperationalMutation(api.createAppointment);
  const move = useOperationalMutation((a: { version: number }) => api.reschedule(rescheduleId, roomId, start, durationMinutes, a.version, moveReason));

  const problems = [
    !patientId && 'Выберите пациента или создайте нового.',
    !chosen && !rescheduleId && 'Выберите услугу.',
    !picked && 'Выберите время и кабинет.',
    mismatch && agreedPair !== pairKey && `Для услуги нужен ${needed}, а в этом слоте ${doctor?.specialty}. Выберите другое время или подтвердите запись.`,
    rescheduleId && !moveReason && 'Укажите причину переноса.',
    past && PAST_DATE_TEXT,
    // День ещё загружается: без проверки смены и занятости записывать нельзя.
    picked && !check && 'Проверяем выбранное время, повторите через секунду.',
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
        complaint: complaint.trim() ? { text: complaint } : undefined,
        waitlistId: fromWaitlist?.id,
        planId: serviceKey.startsWith('plan:') ? planOfItem(serviceKey.slice(5))?.id : undefined,
      },
      { onSuccess: (a) => showScript(a.id, a.firstVisit), onError: toast.fail },
    );
  };

  const finish = () => {
    toast.notify(rescheduleId ? 'Запись перенесена.' : 'Пациент записан. SMS-подтверждение уйдёт, если есть согласие на напоминания.');
    navigate(`/schedule?date=${date}`);
  };

  if (dir.isLoading || (rescheduleId && original.isLoading)) return <Loading />;
  if (fatal(dir.error) || !dir.data) return <ErrorState error={dir.error} />;

  // Слот выбран в сетке: он известен первым. Иначе сначала пациент и услуга, от неё зависят врач и длительность.
  const slotFirst = Boolean(initialStart || rescheduleId);
  const doneSteps = slotFirst ? [picked, Boolean(patientId), Boolean(chosen || rescheduleId)] : [Boolean(patientId), Boolean(chosen), picked];
  const firstOpen = doneSteps.indexOf(false);
  const step = firstOpen < 0 ? 2 : firstOpen;
  const priceList = services.filter((x) => x.durationMin > 0 && !x.archived);
  const serviceOptions: ServiceOption[] = [
    ...activePlans.flatMap((p) =>
      p.items
        .filter((i) => i.state === 'planned')
        .map((i) => ({ key: `plan:${i.id}`, group: `План № ${p.number} · ${p.title}`, label: `${i.tooth} ${i.name}`.trim(), note: `${formatKop(i.priceKop)}, цена плана` })),
    ),
    ...priceList.map((x) => ({ key: `svc:${x.id}`, group: x.category ?? OTHER_CATEGORY, label: x.name, note: `${x.durationMin} мин · ${formatKop(x.priceKop)}` })),
  ];

  const slotCard = (
          <Card aria-labelledby="slot-title">
            <h2 id="slot-title">Слот</h2>
            <div className={s.slotGrid}>
              <TextField label="Дата" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
              <SelectField label="Время" value={minute ?? ''} onChange={(e) => setMinute(e.target.value ? Number(e.target.value) : null)}>
                <option value="">— выберите —</option>
                {TIMES.map((m) => (
                  <option key={m} value={m}>
                    {`${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Кабинет" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
                <option value="">— выберите —</option>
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
                    <DoctorName doctor={doctor} today={today} />
                  ) : picked ? (
                    'Нет смены'
                  ) : (
                    <span className={s.muted}>Подставится по времени</span>
                  )}
                </span>
                {doctor && (
                  <span className={s.doctorNote}>
                    {doctor.specialty}, {experienceText(doctor.practiceSince, today)}
                  </span>
                )}
              </div>
            </div>
            <div className={s.durRow}>
              <span className={s.muted}>{formatDay(date)}</span>
              <Button variant="ghost" aria-expanded={searching} onClick={() => setSearching((v) => !v)}>
                {searching ? 'Скрыть свободное время' : 'Подобрать свободное время'}
              </Button>
            </div>
            {searching && (
              <SlotSearch
                key={needed}
                from={past ? today : date}
                today={today}
                minutes={durationMinutes}
                specialty={needed}
                movingId={rescheduleId || undefined}
                doctors={dir.data.employees}
                rooms={dir.data.rooms}
                onSlot={takeSlot}
              />
            )}
            {fromWaitlist && (
              <Callout tone="info" title="Запись из листа ожидания">
                <span>
                  Нужен: {fromWaitlist.specialty}
                  {fromWaitlist.doctorName ? `, врач ${fromWaitlist.doctorName}` : ', любой врач специализации'} · с {formatDate(fromWaitlist.periodFrom)} по{' '}
                  {formatDate(fromWaitlist.periodTo)}
                  {fromWaitlist.cancelledVisit ? ` · ${fromWaitlist.cancelledVisit.title}` : ''}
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
  );
  const patientCard = !rescheduleId ? (
            <PatientPicker selectedId={patientId} onSelect={setPatientId} onEnter={() => document.getElementsByName('booking-service')[0]?.focus()} />
          ) : (
            <Card>
              <h2>Пациент</h2>
              <p>{original.data?.patientFullName}</p>
              <SelectField label="Причина переноса *" value={moveReason} onChange={(e) => setMoveReason(e.target.value)} hint="Сохраняется в истории визита.">
                <option value="">— выберите —</option>
                {dir.data.rescheduleReasons.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </SelectField>
            </Card>
          );
  const serviceCard = (
          <Card aria-labelledby="svc-title">
            <h2 id="svc-title">Услуга и длительность</h2>
            <ServicePicker
              label={can('plan.view') ? 'Услуга из прейскуранта или плана лечения' : 'Услуга из прейскуранта'}
              options={serviceOptions}
              value={serviceKey}
              onChange={onServiceChange}
              disabled={Boolean(rescheduleId)}
              error={submitted && !chosen && !rescheduleId ? 'Выберите услугу.' : undefined}
            />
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
            {mismatch && (
              <Callout tone="warn" role="alert" title={`Для этой услуги нужен ${needed}, а в выбранное время принимает ${doctor!.specialty}`}>
                {nearest.length > 0 ? (
                  <span className={s.suggest}>
                    Ближайшее подходящее время:
                    {nearest.map(({ slots: [x] }) => (
                      <Button key={x!.start} onClick={() => takeSlot(x!)}>
                        {formatDayMonth(x!.start)}, {hhmm(x!.start)} · {dir.data!.employees.find((e) => e.id === x!.doctorId)?.shortName}
                      </Button>
                    ))}
                  </span>
                ) : (
                  !others.isLoading && <span>Свободного времени у врача «{needed}» на 30 дней вперёд нет.</span>
                )}
                <label className={s.checkRow}>
                  <input type="checkbox" checked={agreedPair === pairKey} onChange={(e) => setAgreedPair(e.target.checked ? pairKey : '')} />
                  Всё равно записать к врачу {doctor!.shortName}
                </label>
              </Callout>
            )}
            {shift && minutesLeft > 0 && (
              <span className={s.muted}>
                До конца смены врача от {hhmm(start)} остаётся {Math.floor(minutesLeft / 60)} ч {minutesLeft % 60} мин. Визит за конец смены система не запишет.
              </span>
            )}
            {!rescheduleId && <Segmented legend="Источник обращения" value={source} onChange={setSource} options={dir.data.leadSources.map((x) => ({ value: x, label: x }))} />}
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
            {past && (
              <Callout tone="danger" role="alert" title="Так записать нельзя">
                <span>{PAST_DATE_TEXT}</span>
              </Callout>
            )}
            {!past && check && check.problems.length > 0 && (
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
  );

  return (
    <form onSubmit={submit} className={s.page} noValidate>
      <PageHeader
        back={{ to: `/schedule?date=${date}`, label: 'Расписание' }}
        title={rescheduleId ? 'Перенос записи' : 'Новая запись'}
        meta={<span className={s.muted}>Enter — записать, Esc — отмена</span>}
      />
      <Steps label="Шаги записи" steps={slotFirst ? ['1. Время', '2. Пациент', '3. Услуга и длительность'] : ['1. Пациент', '2. Услуга и длительность', '3. Время']} current={step} />

      <div className={s.layout}>
        <div className={s.main}>
          {slotFirst && slotCard}
          {patientCard}
          {serviceCard}
          {!slotFirst && slotCard}
        </div>

        <aside className={s.aside}>
          <Card accent aria-labelledby="sum-title">
            <h2 id="sum-title">Итог записи</h2>
            <p>
              {summary.data ? `${summary.data.patient.lastName} ${summary.data.patient.firstName[0]}.${summary.data.patient.middleName ? ` ${summary.data.patient.middleName[0]}.` : ''}` : 'Пациент не выбран'} ·{' '}
              {dir.data.rooms.find((r) => r.id === roomId)?.name ?? 'кабинет не выбран'} · {doctor?.shortName ?? '—'}
              <br />
              {picked ? `${formatDayMonth(date)}, ${hhmm(start)}–${hhmm(clinicIso(date, minute! + durationMinutes))}` : 'Время не выбрано'}
              {chosen && (
                <>
                  <br />
                  {chosen.title}
                </>
              )}
            </p>
            <span className={s.muted}>
              {!summary.data
                ? 'Выберите пациента, услугу и время.'
                : summary.data.patient.reminderChannel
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
            <Button type="submit" variant="primary" size="lg" block disabled={create.isPending || move.isPending || !online}>
              {!online ? 'Нет связи, записать нельзя' : rescheduleId ? 'Перенести (Enter)' : 'Записать (Enter)'}
            </Button>
            <Button block onClick={() => navigate(`/schedule?date=${date}`)}>
              Отмена (Esc)
            </Button>
          </Card>
          {summary.data && <PatientBrief patientId={patientId} />}
        </aside>
      </div>
      {script && <ScriptModal {...script} onDone={finish} />}
    </form>
  );
}
