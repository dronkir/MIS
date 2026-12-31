import { holdsSlot } from '../../domain/appointment';
import { type CabinetInfo, type CabinetOffer, type CabinetSlot, COMPLAINT_MAX, HORIZON_DAYS, isUpcoming, MAX_UPCOMING, type NewPersonInput, offeredSlots, soon } from '../../domain/cabinet';
import { phoneDigits } from '../../domain/masks';
import { checkSlot, freeDay } from '../../domain/schedule';
import { provides } from '../../domain/services';
import { addDays, addMinutes, ageOn, clinicParts, overlaps } from '../../domain/time';
import type { Appointment, Employee, Patient, RoomBlock, Service, Shift } from '../../domain/types';
import { ApiError } from '../contract';
import * as fx from './fixtures';

/** На что пациент записывается сам. Лечение по плану назначает врач, его записывает персонал. */
const OFFERS: { id: string; serviceId: string; title: string; hint: string; urgent?: boolean; /** Название визита, если оно не совпадает с услугой. */ visit?: string; kioskOnly?: boolean; /** Подойдёт и врач, который оказывает эту услугу: визит запишется на неё. */ orServiceId?: string }[] = [
  { id: 'soonest', serviceId: 'k-01', title: 'Осмотр врача', hint: 'Терапевт или хирург, кто раньше свободен', visit: 'Осмотр врача', kioskOnly: true, orServiceId: 'k-02' },
  { id: 'pain', serviceId: 'k-01', title: 'Болит зуб', hint: 'Осмотр врача в ближайшее свободное время', visit: 'Острая боль, осмотр', urgent: true, orServiceId: 'k-02' },
  { id: 'therapist', serviceId: 'k-01', title: 'Консультация терапевта', hint: 'Осмотр и план лечения. Если вы у нас впервые, начните с неё' },
  { id: 'hygiene', serviceId: 'k-07', title: 'Профессиональная чистка', hint: 'Снятие камня и налёта' },
  { id: 'surgeon', serviceId: 'k-02', title: 'Консультация хирурга', hint: 'Удаление зубов, имплантация' },
  { id: 'ortho', serviceId: 'k-03', title: 'Консультация ортопеда', hint: 'Коронки, протезы, виниры' },
];

export interface SelfBookingDeps {
  via: { actor: string; source: string };
  /** За сколько минут до приёма закрывается запись. По умолчанию как на сайте. */
  leadMin?: number;
  /** Киоск вместо «Болит зуб» предлагает осмотр у того, кто раньше свободен (решение 29.12). */
  kiosk?: boolean;
  db: { patients: Patient[]; appointments: Appointment[] };
  shifts: Shift[];
  blocks: RoomBlock[];
  doctors: () => Employee[];
  nextId: (prefix: string) => string;
  audit: (action: string, details: string) => void;
}

/** Самостоятельная запись. Правила одни для сайта, приложения и киоска, различается только вход пациента. */
export function createSelfBooking({ via, leadMin, kiosk = false, db, shifts, blocks, doctors, nextId, audit }: SelfBookingDeps) {
  const log = (action: string, details: string) => audit(action, `${details} (${via.actor})`);
  const fail = (code: string, message: string): never => {
    throw new ApiError(code, message);
  };
  const offer = (id: string) => {
    const o = OFFERS.find((x) => x.id === id) ?? fail('NOT_FOUND', 'На эту услугу запись онлайн закрыта.');
    const service = fx.services.find((x) => x.id === o.serviceId && !x.archived) ?? fail('NOT_FOUND', 'На эту услугу запись онлайн закрыта.');
    return { ...o, service, services: [service, ...fx.services.filter((x) => x.id === o.orServiceId && !x.archived)] };
  };
  const working = () => doctors().filter((d) => !d.dismissed);

  const doctorsFor = (o: { services: Service[] }) => new Set(working().filter((d) => o.services.some((x) => provides(d, x))).map((d) => d.id));

  const free = (minutes: number, doctorIds: Set<string>, moving?: Appointment) => {
    const out = [];
    for (let i = 0; i <= HORIZON_DAYS; i++) {
      const date = addDays(fx.DEMO_TODAY, i);
      const onDay = (x: { start: string }) => x.start.startsWith(date);
      const day = freeDay(date, minutes, fx.DEMO_NOW, db.appointments.filter(onDay), shifts.filter((x) => onDay(x) && doctorIds.has(x.doctorId)), blocks.filter(onDay), moving);
      // Срок следующего этапа назначил врач: раньше него нельзя, ткани ещё не зажили или лаборатория не готова.
      if (moving?.planId && date < clinicParts(moving.start).date) continue;
      const offered = offeredSlots(day, fx.DEMO_NOW, leadMin);
      if (offered.slots.length > 0) out.push(offered);
    }
    return out;
  };
  const place = (slot: { start: string; doctorId: string }, minutes: number, allowed: Set<string>, moving?: Appointment) => {
    const offered = free(minutes, allowed, moving).some((d) => d.slots.some((x) => x.start === slot.start && x.doctorId === slot.doctorId));
    const roomId = shifts.find((x) => x.doctorId === slot.doctorId && x.start <= slot.start && slot.start < x.end)?.roomId;
    const taken = !roomId || checkSlot({ roomId, start: slot.start, durationMin: minutes, ignoreAppointmentId: moving?.id }, db.appointments, shifts, blocks).problems.length > 0;
    if (!offered || taken) fail('APPOINTMENT_OVERLAP', 'Это время только что заняли. Выберите другое.');
    return roomId!;
  };
  const noSelfOverlap = (patientId: string, start: string, end: string, exceptId?: string) => {
    if (db.appointments.some((a) => a.patientId === patientId && a.id !== exceptId && holdsSlot(a) && overlaps(start, end, a.start, a.end))) {
      fail('SELF_OVERLAP', 'На это время вы уже записаны. Выберите другое.');
    }
  };

  const freshStatus = (start: string): Pick<Appointment, 'status' | 'confirmedAt'> =>
    soon(start, fx.DEMO_NOW) ? { status: 'confirmed', confirmedAt: fx.DEMO_NOW } : { status: 'booked', confirmedAt: undefined };

  const checkLimit = (p: Patient) => {
    if (db.appointments.filter((a) => a.patientId === p.id && isUpcoming(a, fx.DEMO_NOW)).length >= MAX_UPCOMING) {
      fail('TOO_MANY_VISITS', `Самостоятельно можно держать не больше ${MAX_UPCOMING} записей. Чтобы перенести визит или записаться ещё раз, позвоните в клинику.`);
    }
  };

  return {
    checkLimit,
    free,
    place,
    noSelfOverlap,
    freshStatus,

    info: (): CabinetInfo => ({
      now: fx.DEMO_NOW,
      clinicPhone: fx.clinicPhone,
      clinicAddress: fx.clinicAddress,
      // Уволенные остаются: их имена нужны в истории визитов.
      doctors: doctors().map(({ id, fullName, specialty, practiceSince, bio }) => ({ id, fullName, specialty, practiceSince, bio })),
      offers: OFFERS.filter((o) => (kiosk ? !o.urgent : !o.kioskOnly) && fx.services.some((x) => x.id === o.serviceId && !x.archived)).map((o): CabinetOffer => {
        const { service } = offer(o.id);
        return { id: o.id, title: o.title, hint: o.hint, urgent: o.urgent, durationMin: service.durationMin, priceKop: service.priceKop };
      }),
    }),

    slots(offerId: string) {
      const o = offer(offerId);
      return free(o.service.durationMin, doctorsFor(o));
    },

    /** Карточка пациента: найденная по телефону, имени и дате рождения или новая. */
    addPatient(phone: string, input: NewPersonInput): Patient {
      const names = { lastName: input.lastName.trim(), firstName: input.firstName.trim(), middleName: input.middleName.trim() };
      if (!names.lastName || !names.firstName) fail('VALIDATION', 'Укажите фамилию и имя.');
      if (input.birthDate > fx.DEMO_TODAY) fail('VALIDATION', 'Проверьте дату рождения.');
      const child = ageOn(input.birthDate, fx.DEMO_TODAY) < 18;
      if (child && !input.representative?.trim()) fail('VALIDATION', 'Укажите ФИО родителя или законного представителя.');
      const key = (p: Pick<Patient, 'lastName' | 'firstName' | 'birthDate'>) => `${p.lastName} ${p.firstName} ${p.birthDate}`.toLowerCase().replaceAll('ё', 'е');
      // Тот же телефон, те же имя и дата рождения: это он и есть, вторую карточку не заводим.
      const same = db.patients.find((p) => phoneDigits(p.phone) === phoneDigits(phone) && key(p) === key({ ...names, birthDate: input.birthDate }));
      if (same) return same;
      const id = nextId('p');
      const p: Patient = {
        id,
        ...names,
        birthDate: input.birthDate,
        phone,
        sex: '',
        cardNo: id.slice(1).padStart(6, '0'),
        source: via.source,
        createdAt: fx.DEMO_NOW,
        representative: child ? { fullName: input.representative!.trim(), document: '' } : undefined,
        medicalAlerts: [],
        doctorAlerts: [],
        markers: [],
        complaints: [],
        reminderChannel: input.reminders ? 'sms' : null,
        documents: input.reminders ? [{ kind: 'reminders_consent', signedAt: fx.DEMO_NOW, signedBy: via.actor, scanAttached: false }] : [],
        advanceKop: 0,
      };
      db.patients.push(p);
      log('patient.created', `пациент ${id}`);
      return p;
    },

    book(p: Patient, { offerId, slot, complaint }: { offerId: string; slot: CabinetSlot; complaint?: string }): Appointment {
      const o = offer(offerId);
      const text = complaint?.trim() ?? '';
      if (o.urgent && !text) fail('VALIDATION', 'Опишите, что беспокоит: врач подготовится к приёму.');
      if (text.length > COMPLAINT_MAX) fail('VALIDATION', `Опишите короче: до ${COMPLAINT_MAX} знаков.`);
      checkLimit(p);
      const minutes = o.service.durationMin;
      const end = addMinutes(slot.start, minutes);
      noSelfOverlap(p.id, slot.start, end);
      const roomId = place(slot, minutes, doctorsFor(o));
      const doctor = working().find((d) => d.id === slot.doctorId)!;
      const service = o.services.find((x) => provides(doctor, x)) ?? o.service;
      const a: Appointment = {
        id: nextId('a'),
        patientId: p.id,
        doctorId: slot.doctorId,
        roomId,
        start: slot.start,
        end,
        ...freshStatus(slot.start),
        title: o.visit ?? service.name,
        serviceIds: [service.id],
        source: via.source,
        firstVisit: !db.appointments.some((x) => x.patientId === p.id && x.status === 'completed'),
        createdBy: via.actor,
        version: 1,
      };
      db.appointments.push(a);
      if (text) p.complaints.push({ id: nextId('c'), text, status: 'active', createdAt: fx.DEMO_NOW, createdBy: via.actor, appointmentId: a.id });
      else {
        const open = p.complaints.find((c) => c.status === 'active' && !c.appointmentId);
        if (open) open.appointmentId = a.id;
      }
      log('appointment.created', `визит ${a.id}, пациент ${p.id}`);
      return a;
    },
  };
}
