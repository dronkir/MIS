import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import { qk, useAppointment, useDay, useDirectory, useFreeDays, useOperationalMutation, usePatientSummary, useWaitlist } from '../../data/queries';
import { MOVABLE_STATUSES, STATUS_LABEL } from '../../domain/appointment';
import { formatKop } from '../../domain/money';
import type { FreeSlot } from '../../domain/schedule';
import { renderScript } from '../../domain/script';
import { DEFAULT_VISIT_MIN, groupByCategory, provides, providersOf, slotFilter, visitLengthProblem, visitLimit } from '../../domain/services';
import { addDays, addMinutes, clinicParts, durationMin, formatDate, formatDay, formatDayMonth, hhmm, monthEnd, monthStart } from '../../domain/time';
import { Button, Callout, Card, ErrorState, LinkButton, Loading, PageHeader, Segmented, SelectField, TextArea, useToast } from '../../ui';
import s from './booking.module.css';
import { DurationField } from './DurationField';
import { FreeCalendar } from './FreeCalendar';
import { FreeTimes } from './FreeTimes';
import { PatientBrief, PatientPicker } from './PatientPicker';
import { ScriptModal, type Script } from './ScriptModal';
import w from './wizard.module.css';

type Step = 'patient' | 'service' | 'date' | 'time' | 'confirm';
const STEP_LABEL: Record<Step, string> = { patient: 'Пациент', service: 'Услуга', date: 'Дата', time: 'Время', confirm: 'Проверка' };
const NEW_STEPS: Step[] = ['patient', 'service', 'date', 'time', 'confirm'];
const MOVE_STEPS: Step[] = ['date', 'time', 'confirm'];

const max = (a: string, b: string) => (a > b ? a : b);

/**
 * Пошаговая запись и перенос для оператора КЦ (решение 24.12): один вопрос на экран.
 * Услуга идёт до даты: от неё зависят врач и длительность, а значит, и то, какие дни свободны.
 */
export function BookingWizard() {
  const { today } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const movingId = params.get('reschedule') ?? '';
  const original = useAppointment(movingId, Boolean(movingId));
  const waitlistId = params.get('waitlist') ?? '';
  const waiting = useWaitlist(Boolean(waitlistId)).data?.find((x) => x.id === waitlistId);
  const dir = useDirectory();

  // Время, выбранное кликом по сетке расписания: предложим его, если оно подойдёт под услугу.
  const [preset, setPreset] = useState(() => ({ start: params.get('start') ?? '', roomId: params.get('room') ?? '' }));
  const [presetLost, setPresetLost] = useState(false);
  const [patientId, setPatientId] = useState(params.get('patient') ?? '');
  const [serviceId, setServiceId] = useState('');
  const [minutes, setMinutes] = useState(DEFAULT_VISIT_MIN);
  const [complaint, setComplaint] = useState('');
  const [pickedSource, setSource] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [month, setMonth] = useState(() => monthStart(max(today, preset.start ? clinicParts(preset.start).date : (params.get('date') ?? today))));
  const [date, setDate] = useState('');
  const [slot, setSlot] = useState<FreeSlot | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [script, setScript] = useState<Script | null>(null);

  const employees = dir.data?.employees ?? [];
  const doctors = employees.filter((e) => !e.dismissed);
  const services = dir.data?.services ?? [];
  const doctorById = (id: string | undefined) => doctors.find((e) => e.id === id);
  const source = pickedSource || (dir.data?.leadSources[0] ?? '');
  const service = services.find((x) => x.id === serviceId);
  // К врачу записывают только на услуги из его перечня. При переносе прежний врач остаётся всегда.
  const visitServices = movingId ? services.filter((x) => original.data?.serviceIds.includes(x.id)) : service ? [service] : [];
  const suitable = doctors.filter((e) => (movingId && e.id === original.data?.doctorId) || visitServices.every((x) => provides(e, x)));
  // Перенос длительность не меняет: на его шагах её не спрашивают.
  const limit = visitLimit(serviceId ? [serviceId] : [], services);
  const durationOk = !visitLengthProblem(minutes, limit);

  useEffect(() => {
    if (waiting?.complaint) setComplaint((c) => c || waiting.complaint!);
  }, [waiting]);

  // Врач уже известен, если пациент ждёт именно его или оператор нажал на время в его смене: услуги покажем только его.
  const presetDay = useDay(preset.start ? clinicParts(preset.start).date : today).data;
  const knownDoctor =
    waiting?.doctorId ?? (preset.start ? presetDay?.shifts.find((x) => x.roomId === preset.roomId && x.start <= preset.start && preset.start < x.end)?.doctorId : undefined);
  const [doctorTouched, setDoctorTouched] = useState(false);
  const knownWorks = Boolean(doctorById(knownDoctor));
  useEffect(() => {
    if (!movingId && !doctorTouched && !serviceId && knownDoctor && knownWorks) setDoctorId(knownDoctor);
  }, [movingId, doctorTouched, serviceId, knownDoctor, knownWorks]);

  // Перенос: пациент, длительность и врач берутся из визита один раз.
  const loadedId = original.data?.id;
  const directoryReady = Boolean(dir.data);
  useEffect(() => {
    const a = original.data;
    if (!a || !directoryReady) return;
    setPatientId(a.patientId);
    setMinutes(durationMin(a.start, a.end));
    setDoctorId(doctorById(a.doctorId) ? a.doctorId : '');
    setMonth(monthStart(max(today, clinicParts(a.start).date)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- повторная загрузка визита не должна сбрасывать выбор оператора
  }, [loadedId, directoryReady]);

  const steps = movingId ? MOVE_STEPS : NEW_STEPS;
  const done: Record<Step, boolean> = {
    patient: Boolean(patientId),
    service: Boolean(service) && durationOk,
    date: Boolean(date),
    time: Boolean(slot),
    confirm: false,
  };
  const reachable = steps.findIndex((x) => !done[x]);
  const [initialStep] = useState<Step>(movingId ? 'date' : patientId ? 'service' : 'patient');
  // Шаг хранится в адресе, чтобы «Назад» в браузере возвращал на прошлый экран. Перескочить незаполненный шаг нельзя.
  const wanted = steps.indexOf((params.get('step') as Step | null) ?? initialStep);
  const index = Math.min(Math.max(wanted, 0), reachable);
  const step = steps[index];

  const go = (to: Step) => {
    const next = new URLSearchParams(params);
    next.set('step', to);
    setParams(next);
  };

  const heading = useRef<HTMLHeadingElement>(null);
  const lastStep = useRef(step);
  useEffect(() => {
    if (lastStep.current === step) return;
    lastStep.current = step;
    window.scrollTo(0, 0);
    // На первом шаге фокус забирает поле поиска.
    if (step !== 'patient') heading.current?.focus();
  }, [step]);

  const query = {
    from: max(month, today),
    to: monthEnd(month),
    durationMin: minutes,
    ...slotFilter(visitServices, doctors),
    doctorId: doctorId || undefined,
    movingId: movingId || undefined,
  };
  const free = useFreeDays(query, durationOk && (step === 'date' || step === 'time' || step === 'confirm') && (!movingId || Boolean(patientId)));
  const days = free.data ?? [];
  const day = days.find((d) => d.date === date);
  // Пока оператор говорит с пациентом, время могли занять.
  const slotTaken = Boolean(slot && !script && free.data && !day?.slots.some((x) => x.start === slot.start && x.roomId === slot.roomId));

  const summary = usePatientSummary(patientId || undefined);
  const patient = summary.data?.patient;
  const patientName = patient ? [patient.lastName, patient.firstName, patient.middleName].filter(Boolean).join(' ') : '';
  const slotDoctor = employees.find((e) => e.id === slot?.doctorId);
  const roomName = (id: string) => dir.data?.rooms.find((r) => r.id === id)?.name ?? '';

  const create = useOperationalMutation(api.createAppointment);
  const move = useOperationalMutation((a: { slot: FreeSlot; version: number }) => api.reschedule(movingId, a.slot.roomId, a.slot.start, minutes, a.version, moveReason));

  const resetSlot = () => {
    setDate('');
    setSlot(null);
  };

  const chooseService = (id: string) => {
    setServiceId(id);
    resetSlot();
    const svc = services.find((x) => x.id === id);
    if (!svc) return;
    if (svc.durationMin > 0) setMinutes(svc.durationMin);
  };

  const chooseDoctor = (id: string) => {
    setDoctorTouched(true);
    setDoctorId(id);
    resetSlot();
  };

  const afterService = async () => {
    if (preset.start) {
      const on = clinicParts(preset.start).date;
      const q = { from: on, to: on, durationMin: minutes, ...slotFilter(visitServices, doctors), doctorId: doctorId || undefined };
      const [d] = await qc.fetchQuery({ queryKey: qk.freeDays(q), queryFn: () => api.freeDays(q) }).catch(() => []);
      const match = d?.slots.find((x) => x.start === preset.start && x.roomId === preset.roomId);
      setPreset({ start: '', roomId: '' });
      if (match) {
        setMonth(monthStart(on));
        setDate(on);
        setSlot(match);
        go('confirm');
        return;
      }
      setPresetLost(true);
    }
    go('date');
  };

  const chooseDate = (d: string) => {
    setMonth(monthStart(d));
    setDate(d);
    setSlot(null);
    go('time');
  };
  const chooseSlot = (x: FreeSlot) => {
    setDate(clinicParts(x.start).date);
    setSlot(x);
    go('confirm');
  };

  const submit = () => {
    setSubmitted(true);
    if (!slot || slotTaken || (movingId && !moveReason)) return;
    const showScript = (appointmentId: string, firstVisit: boolean) => {
      const tpl = dir.data!.bookingScript;
      const price = (service ?? services.find((x) => x.id === original.data?.serviceIds[0]))?.priceKop;
      setScript({
        appointmentId,
        version: tpl.version,
        lines: renderScript(tpl, {
          doctor: slotDoctor?.fullName ?? '—',
          specialty: slotDoctor?.specialty ?? '',
          date: formatDayMonth(slot.start),
          time: hhmm(slot.start),
          address: dir.data!.clinicAddress,
          price: price !== undefined ? formatKop(price) : 'по прейскуранту',
          firstVisit,
        }),
      });
    };
    const onError = (e: unknown) => {
      toast.fail(e);
      void qc.invalidateQueries({ queryKey: ['free-days'] });
    };
    if (movingId) {
      move.mutate({ slot, version: original.data!.version }, { onSuccess: () => showScript(movingId, original.data!.firstVisit), onError });
      return;
    }
    create.mutate(
      {
        patientId,
        roomId: slot.roomId,
        start: slot.start,
        durationMin: minutes,
        serviceIds: [service!.id],
        title: service!.name,
        source,
        complaint: complaint.trim() ? { text: complaint } : undefined,
        waitlistId: waiting?.id,
      },
      { onSuccess: (a) => showScript(a.id, a.firstVisit), onError },
    );
  };

  if (dir.isLoading || (movingId && original.isLoading)) return <Loading />;
  if (fatal(dir.error) || !dir.data) return <ErrorState error={dir.error} />;
  if (movingId && !original.data) return <ErrorState error={original.error} />;
  if (original.data && !script && !move.isPending && !MOVABLE_STATUSES.includes(original.data.status)) {
    return (
      <Card>
        <Callout tone="warn" title="Этот визит перенести нельзя">
          <span>Его статус: «{STATUS_LABEL[original.data.status]}». Перенести можно только визит, на который пациент ещё не пришёл.</span>
        </Callout>
        <div>
          <LinkButton to={`/patients/${original.data.patientId}`}>К карточке пациента</LinkButton>
        </div>
      </Card>
    );
  }

  const picked = doctorById(doctorId);
  const offered = services.filter((x) => x.durationMin > 0 && (!picked || provides(picked, x)));
  const doctorSelect = (hint?: string) => (
    <SelectField label="Врач" value={doctorId} onChange={(e) => chooseDoctor(e.target.value)} hint={hint}>
      <option value="">{visitServices.length > 0 ? 'Любой, кто оказывает услугу' : 'Любой врач'}</option>
      {suitable.map((e) => (
        <option key={e.id} value={e.id}>
          {e.shortName}, {e.specialty}
        </option>
      ))}
    </SelectField>
  );
  const freeDates = days.filter((d) => d.slots.length > 0).map((d) => d.date);
  const chosen: { step: Step; value: string }[] = [
    { step: 'patient' as const, value: patientName },
    { step: 'service' as const, value: service ? `${service.name}, ${minutes} мин` : '' },
    { step: 'date' as const, value: date ? formatDay(date) : '' },
    { step: 'time' as const, value: slot ? `${hhmm(slot.start)}, ${slotDoctor?.shortName ?? ''}` : '' },
  ].filter((x) => steps.indexOf(x.step) >= 0 && steps.indexOf(x.step) < index);

  const back = index > 0 && <Button onClick={() => go(steps[index - 1])}>‹ Назад</Button>;
  const title = (text: string) => (
    <h2 ref={heading} tabIndex={-1} className={w.title}>
      {text}
    </h2>
  );

  return (
    <div className={w.page}>
      <PageHeader
        back={{ to: movingId ? `/patients/${patientId}` : '/schedule', label: movingId ? 'Карточка пациента' : 'Расписание' }}
        title={movingId ? 'Перенос записи' : 'Новая запись'}
      />
      <ol className={w.steps} aria-label="Шаги записи">
        {steps.map((x, i) => {
          const value = chosen.find((c) => c.step === x)?.value;
          return (
            <li key={x} className={i === index ? w.stepCurrent : i < index ? w.stepDone : undefined} aria-current={i === index ? 'step' : undefined}>
              <button type="button" disabled={i >= index} onClick={() => go(x)} aria-label={i < index ? `Изменить: ${STEP_LABEL[x]}, ${value}` : undefined}>
                <span className={w.stepName}>
                  {i < index ? '✓' : `${i + 1}.`} {STEP_LABEL[x]}
                </span>
                {value && <span className={w.stepValue}>{value}</span>}
              </button>
            </li>
          );
        })}
      </ol>

      {original.data && !script && (
        <Callout tone="info" title={`Переносим: ${original.data.patientFullName}`}>
          <span>
            Сейчас записан на {formatDay(clinicParts(original.data.start).date)}, {hhmm(original.data.start)} · {original.data.title} · {minutes} мин ·{' '}
            {employees.find((e) => e.id === original.data!.doctorId)?.shortName}
          </span>
        </Callout>
      )}
      {waiting && index > 0 && step !== 'confirm' && (
        <Callout tone="info" title="Запись из листа ожидания">
          <span>
            Нужен {waiting.doctorName ?? `любой ${waiting.specialty}`} · на {formatDate(waiting.date)}
            {waiting.cancelledVisit ? ` · ${waiting.cancelledVisit.title}` : ''}
            {waiting.note ? ` · ${waiting.note}` : ''}
          </span>
        </Callout>
      )}

      {step === 'patient' && (
        <>
          <PatientPicker selectedId={patientId} onSelect={setPatientId} />
          {patientId && <PatientBrief patientId={patientId} />}
          <div className={w.nav}>
            <Button variant="primary" size="lg" disabled={!patientId} onClick={() => go('service')}>
              Дальше: услуга ›
            </Button>
          </div>
        </>
      )}

      {step === 'service' && (
        <Card>
          {title('На что и к кому записать?')}
          {doctorSelect(
            picked
              ? `В списке ниже только услуги этого врача: ${offered.length}. Нужна другая услуга? Выберите «Любой».`
              : service
                ? 'Здесь только врачи, которые оказывают выбранную услугу.'
                : 'Если пациент просит конкретного врача, выберите его: останутся только его услуги.',
          )}
          <SelectField label="Услуга *" value={serviceId} onChange={(e) => chooseService(e.target.value)} hint="Не знаете, что нужно пациенту? Выберите консультацию.">
            <option value="">— выберите —</option>
            {groupByCategory(offered).map(([name, list]) => (
              <optgroup key={name} label={name}>
                {list.map((x) => {
                  const nobody = providersOf(x, doctors).length === 0;
                  return (
                    <option key={x.id} value={x.id} disabled={nobody}>
                      {x.name} · {nobody ? 'нет врача' : `${x.durationMin} мин · ${formatKop(x.priceKop)}`}
                    </option>
                  );
                })}
              </optgroup>
            ))}
          </SelectField>
          {service && (
            <DurationField
              key={serviceId}
              value={minutes}
              limit={limit}
              onChange={(m) => {
                setMinutes(m);
                resetSlot();
              }}
            />
          )}
          <TextArea
            label="Жалоба со слов пациента"
            rows={2}
            value={complaint}
            onChange={(e) => setComplaint(e.target.value)}
            placeholder="Например: болит зуб справа внизу, ночью"
            hint="Необязательно. Врач увидит её на приёме."
          />
          <div className={w.nav}>
            {back}
            <Button variant="primary" size="lg" disabled={!done.service} onClick={() => void afterService()}>
              Дальше: дата ›
            </Button>
          </div>
        </Card>
      )}

      {step === 'date' && (
        <Card>
          {title('На какой день?')}
          {presetLost && (
            <Callout tone="warn" title="Время, выбранное в расписании, не подошло">
              <span>Визит в него не помещается, или в это время принимает врач, который эту услугу не оказывает. Выберите другой день.</span>
            </Callout>
          )}
          <div className={w.filters}>{doctorSelect()}</div>
          {free.error && !free.data ? (
            <ErrorState error={free.error} />
          ) : (
            <FreeCalendar
              month={month}
              days={days}
              loading={free.isLoading}
              today={today}
              minutes={minutes}
              selected={date}
              doctorName={(id) => employees.find((e) => e.id === id)?.shortName ?? ''}
              onMonth={setMonth}
              onDate={chooseDate}
              onSlot={chooseSlot}
              onAnyDoctor={doctorId && suitable.length > 1 ? () => chooseDoctor('') : undefined}
            />
          )}
          <div className={w.nav}>{back}</div>
        </Card>
      )}

      {step === 'time' && (
        <Card>
          {title(`${formatDay(date)}: на какое время?`)}
          {free.isLoading ? (
            <Loading />
          ) : (
            <FreeTimes slots={day?.slots ?? []} selected={slot} doctors={employees} roomName={roomName} today={today} onSlot={chooseSlot} />
          )}
          <div className={w.nav}>
            {back}
            <DayStep dates={freeDates} date={date} dir={-1} onDate={chooseDate} />
            <DayStep dates={freeDates} date={date} dir={1} onDate={chooseDate} />
          </div>
        </Card>
      )}

      {step === 'confirm' && slot && (
        <Card accent>
          {title('Проверьте с пациентом')}
          <dl className={w.check}>
            <div>
              <dt>Когда</dt>
              <dd className={w.when}>
                {formatDay(date)}, {hhmm(slot.start)}–{hhmm(addMinutes(slot.start, minutes))}
              </dd>
            </div>
            <div>
              <dt>Врач</dt>
              <dd>
                {slotDoctor?.fullName}, {slotDoctor?.specialty} · {roomName(slot.roomId)}
              </dd>
            </div>
            <div>
              <dt>Пациент</dt>
              <dd>
                {patientName} · {patient?.phone}
              </dd>
            </div>
            <div>
              <dt>Услуга</dt>
              <dd>
                {service ? `${service.name} · ${formatKop(service.priceKop)}` : original.data?.title} · {minutes} мин
              </dd>
            </div>
          </dl>
          {movingId ? (
            <SelectField
              label="Причина переноса *"
              value={moveReason}
              onChange={(e) => setMoveReason(e.target.value)}
              error={submitted && !moveReason ? 'Укажите причину' : undefined}
            >
              <option value="">— выберите —</option>
              {(dir.data?.rescheduleReasons ?? []).map((r) => (
                <option key={r}>{r}</option>
              ))}
            </SelectField>
          ) : (
            <Segmented legend="Откуда обратился" value={source} onChange={setSource} options={(dir.data?.leadSources ?? []).map((x) => ({ value: x, label: x }))} />
          )}
          {slotTaken && (
            <Callout tone="danger" role="alert" title="Это время только что заняли">
              <span>Вернитесь на шаг назад и выберите другое.</span>
            </Callout>
          )}
          <span className={s.muted}>
            {patient?.reminderChannel ? 'Перед визитом пациенту уйдёт напоминание.' : 'Согласия на напоминания нет: SMS не уйдёт. Попросите пациента записать время.'}
          </span>
          <div className={w.nav}>
            {back}
            <Button variant="primary" size="lg" disabled={slotTaken || create.isPending || move.isPending} onClick={submit}>
              {movingId ? 'Перенести' : 'Записать'}
            </Button>
          </div>
        </Card>
      )}

      {script && (
        <ScriptModal
          {...script}
          onDone={() => {
            toast.notify(movingId ? 'Запись перенесена.' : 'Пациент записан.');
            navigate(`/patients/${patientId}`);
          }}
        />
      )}
    </div>
  );
}

/** Соседний день со свободным временем в том же месяце. */
function DayStep({ dates, date, dir, onDate }: { dates: string[]; date: string; dir: 1 | -1; onDate: (d: string) => void }) {
  const next = dir > 0 ? dates.find((d) => d > date) : dates.filter((d) => d < date).at(-1);
  if (!next) return null;
  const label = next === addDays(date, dir) ? formatDay(next) : `Ближайший свободный: ${formatDay(next)}`;
  return (
    <Button variant="ghost" onClick={() => onDate(next)}>
      {dir > 0 ? `${label} ›` : `‹ ${label}`}
    </Button>
  );
}
