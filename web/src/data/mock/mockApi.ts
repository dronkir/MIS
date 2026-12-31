/**
 * Демо-реализация контракта в памяти браузера. Ведёт себя как сервер:
 * проверяет права текущего пользователя, конфликты записи, обязательные документы
 * и версию записи; не отдаёт текст медпредупреждений без права patient.medical.view.
 * Данные сбрасываются при перезагрузке страницы.
 */
import { amountOf, canChangeConfirmation, canTransition, canUndoArrival, holdsSlot, MOVABLE_STATUSES, paymentState, STATUS_LABEL, TRANSITIONS, UNDOABLE_STATUSES } from '../../domain/appointment';
import { buildBoard } from '../../domain/board';
import { adminDocsReady, consentOf, idsKindsFor, IDS_LABEL, isSigned, startGate } from '../../domain/consents';
import { questionsFor, syncHealthForm, validateAnswers } from '../../domain/healthForm';
import { checkBirthDate, emailError, hideEmail, phoneError } from '../../domain/masks';
import { canRemoveItem, FIRST_STAGE, hasUnsigned, isItemAgreed, stagesHidden } from '../../domain/plan';
import { checkSlot, freeDay, PAST_DATE_TEXT } from '../../domain/schedule';
import { visitLengthProblem, visitLimit } from '../../domain/services';
import { settingsError } from '../../domain/sms';
import { shortNameOf } from '../../domain/staff';
import { OTHER_REASON, WAITLIST_NOTE_MAX } from '../../domain/waitlist';
import { addDays, addMinutes, ageOn, clinicParts, durationMin, formatDate, hhmm } from '../../domain/time';
import type {
  MarkerCode,
  Appointment,
  DiaryTemplate,
  Encounter,
  Patient,
  PatientDocument,
  Permission,
  RenderedService,
  RoomBlock,
  Shift,
  SignedEstimate,
  TimelineEvent,
  TreatmentPlan,
  WaitlistEntry,
} from '../../domain/types';
import { ApiError, type AppointmentView, type CloseEncounterInput, type ComplaintBrief, type MiniMisApi, type NewWaitlistInput, type PlanBrief, type WaitlistItem } from '../contract';
import { createBillingMock, type MockReceipt } from './billingMock';
import { createBackofficeMock } from './backofficeMock';
import { createKioskMock } from './kioskMock';
import { createAppMock } from './appMock';
import { createCabinetMock, VIA_APP, VIA_SITE } from './cabinetMock';
import * as fx from './fixtures';
import { allReceipts, cashShifts, history } from './history';
import { createReportsMock } from './reportsMock';
import { createPricelistMock } from './pricelistMock';
import { createDoctorKpiMock } from './doctorKpiMock';
import { createPayrollMock } from './payrollMock';
import { createRosterMock } from './rosterMock';
import { createDevicesMock } from './devicesMock';
import { createStaffMock } from './staffMock';

const clone = <T>(x: T): T => structuredClone(x);

/** Смены врачей и технические перерывы для записи. Их пересобирает график из утверждённых месяцев. */
const shifts: Shift[] = [];
const blocks: RoomBlock[] = [];
const db = {
  patients: clone([...fx.patients, ...history.patients]),
  appointments: clone([...fx.appointments, ...history.appointments]),
  rendered: clone([...fx.renderedServices, ...history.rendered]),
  receipts: clone(allReceipts) as MockReceipt[],
  plans: clone(fx.plans),
  /** ПЛН-03: сметы в том виде, в каком их подписали. Только добавляются. */
  signed: [] as { planId: string; estimate: SignedEstimate }[],
  charts: clone(fx.charts),
  encounters: clone(fx.encounters),
  recalls: clone(fx.recalls),
  reminderSettings: clone(fx.reminderSettings),
  log: clone(fx.notificationLog),
  status: clone(fx.clinicStatus),
  waitlist: clone(fx.waitlist),
  submissions: clone(fx.submissions),
  /** Шаблоны врачей: чужие не отдаются. */
  diaryTemplates: [] as (DiaryTemplate & { ownerId: string })[],
  planTemplates: clone(fx.planTemplates),
  /** Журнал действий (audit_log): здесь — подтверждения текста оператора и операции с жалобами. */
  audit: [] as { at: string; who: string; action: string; details: string }[],
  seq: 1000,
};

let viewer: { name: string; doctorId?: string; userId?: string; permissions: Permission[] } = { name: '', permissions: [] };

/** Сессия «сервера»: на настоящем сервере это cookie и /auth/me. */
export function setMockViewer(v: typeof viewer) {
  viewer = v;
}

const nextId = (prefix: string) => `${prefix}${++db.seq}`;
const can = (p: Permission) => viewer.permissions.includes(p);
const require = (p: Permission) => {
  if (!can(p)) throw new ApiError('PERMISSION_DENIED', 'Недостаточно прав для этого действия.');
};
/** Жалобу записывает тот, кто записывает пациента или ведёт приём. Ассистент только смотрит (решение 22.12). */
const requireComplaintAccess = () => {
  if (!can('appointment.create')) require('encounter.edit');
};
/** Вести приём может только лечащий врач визита. Ассистент только смотрит (решение 22.12). */
const requireOwnVisit = (a: Appointment) => {
  if (viewer.doctorId !== a.doctorId) throw new ApiError('NOT_TREATING_DOCTOR', 'Это приём другого врача.');
};
const delay = <T>(value: T): Promise<T> => new Promise((r) => setTimeout(() => r(value), 60));

const shortName = (p: Patient) => `${p.lastName} ${p.firstName[0]}.`;
const shortOf = (name: string) => name.split(' ').map((w, n) => (n ? `${w[0]}.` : w)).join(' ');
const initials = (p: Patient) => `${p.lastName} ${p.firstName[0]}.${p.middleName ? ` ${p.middleName[0]}.` : ''}`;
const fullName = (p: Patient) => [p.lastName, p.firstName, p.middleName].filter(Boolean).join(' ');
const patientById = (id: string) => {
  const p = db.patients.find((x) => x.id === id);
  if (!p) throw new ApiError('NOT_FOUND', 'Пациент не найден.');
  return p;
};
const apptById = (id: string) => {
  const a = db.appointments.find((x) => x.id === id);
  if (!a) throw new ApiError('NOT_FOUND', 'Визит не найден.');
  return a;
};
const employeeName = (id: string) => staff.doctors().find((e) => e.id === id)?.shortName ?? '—';
const roomName = (id: string) => fx.rooms.find((r) => r.id === id)?.name ?? '—';
const dueOf = (r: RenderedService) => amountOf(r) - r.paidKop;

const audit = (action: string, details: string) => db.audit.push({ at: fx.DEMO_NOW, who: viewer.name, action, details });

/** Самая свежая активная жалоба. */
function activeComplaint(p: Patient): ComplaintBrief | undefined {
  const c = p.complaints.filter((x) => x.status === 'active').sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
  return c ? { text: c.text } : undefined;
}

/** Системные маркеры считает сервер; ручные хранятся у пациента. Порядок — по важности. */
function markersOf(p: Patient): MarkerCode[] {
  const sys: MarkerCode[] = [];
  const c = activeComplaint(p);
  if (c) sys.push('complaint');
  // Даже сам факт медпредупреждения — сведение о здоровье: без полной карточки не отдаём.
  if (p.medicalAlerts.length > 0 && can('patient.card.view')) sys.push('medical');
  // Первичный = договор ещё не подписан: ему нужно «Оформление прихода».
  if (!isSigned(p, 'contract')) sys.push('first');
  if (debtOf(p.id) > 0) sys.push('debt');
  if (ageOn(p.birthDate, fx.DEMO_TODAY) < 18) sys.push('child');
  return [...sys, ...p.markers];
}

function view(a: Appointment): AppointmentView {
  const p = patientById(a.patientId);
  const services = db.rendered.filter((r) => r.appointmentId === a.id);
  const visitServices = fx.services.filter((s) => a.serviceIds.includes(s.id));
  const full = can('patient.card.view');
  return {
    ...clone(a),
    // Оператор КЦ видит, на что пациент записан, но не что ему сделали: это уже врачебная тайна.
    ...(!full && { emergencyReason: undefined, treatmentDeclinedAt: undefined, planId: undefined }),
    ...(!full && ['in_chair', 'completed'].includes(a.status) && { title: 'Приём', serviceIds: [] }),
    patientShortName: shortName(p),
    patientFullName: fullName(p),
    patientPhone: can('patient.contacts.view') ? p.phone : '',
    patientBirthDate: p.birthDate,
    hasMedicalAlert: full && p.medicalAlerts.length > 0,
    markers: markersOf(p),
    activeComplaint: activeComplaint(p),
    payment: paymentState(services),
    dueKop: services.reduce((s, r) => s + dueOf(r), 0),
    adminDocsReady: adminDocsReady(p),
    missingIds: idsKindsFor(full ? visitServices : [], a.firstVisit)
      .filter((k) => !isSigned(p, `ids_${k}`))
      .map((k) => IDS_LABEL[k]),
  };
}

function storeSigned(plan: TreatmentPlan, signedAt: string, recordedBy: string) {
  const brief = { revision: plan.signed.length + 1, signedAt, totalKop: plan.items.reduce((s, i) => s + i.priceKop, 0) };
  plan.signed.push(brief);
  const stages = plan.stages
    .map((title) => ({
      title,
      items: plan.items
        .filter((i) => i.stage === title)
        .map((i) => ({ id: i.id, code: fx.services.find((x) => x.id === i.serviceId)!.code, name: i.name, tooth: i.tooth, includes: [...(i.includes ?? [])], priceKop: i.priceKop })),
    }))
    .filter((x) => x.items.length > 0);
  const doctorName = staff.doctors().find((e) => e.id === plan.doctorId)!.fullName;
  db.signed.push({ planId: plan.id, estimate: { ...brief, planNumber: plan.number, title: plan.title, patientId: plan.patientId, patientName: fullName(patientById(plan.patientId)), doctorName, recordedBy, stages } });
}

type WaitlistTarget = Pick<NewWaitlistInput, 'taskType' | 'specialty' | 'doctorId' | 'date' | 'note'>;
const checkNote = (text?: string) => {
  if ((text?.length ?? 0) > WAITLIST_NOTE_MAX) throw new ApiError('VALIDATION', `Комментарий: не больше ${WAITLIST_NOTE_MAX} знаков.`);
};
function checkWaitDate(date: string) {
  if (!date) throw new ApiError('VALIDATION', 'Укажите дату.');
  if (date < fx.DEMO_TODAY) throw new ApiError('VALIDATION', 'Эта дата уже прошла. Укажите сегодняшнюю или будущую.');
}
function waitingById(id: string) {
  const w = db.waitlist.find((x) => x.id === id);
  if (!w) throw new ApiError('NOT_FOUND', 'Запись листа ожидания не найдена.');
  if (w.status !== 'waiting') throw new ApiError('INVALID_STATUS', 'Пациента уже записали или сняли с листа. Обновите список.');
  return w;
}
function checkWaitlist(input: WaitlistTarget) {
  if (!pricelist.lists().waitlistTaskTypes.includes(input.taskType)) throw new ApiError('VALIDATION', 'Выберите тип задачи из списка.');
  checkNote(input.note);
  if (!input.specialty) throw new ApiError('VALIDATION', 'Укажите специализацию.');
  const doctor = staff.doctors().find((e) => e.id === input.doctorId);
  if (doctor?.dismissed) throw new ApiError('VALIDATION', 'Этот врач больше не работает. Выберите другого.');
  if (input.doctorId && doctor?.specialty !== input.specialty) {
    throw new ApiError('VALIDATION', 'Врач не относится к выбранной специализации.');
  }
  checkWaitDate(input.date);
}

function cancel(a: Appointment, reason: string) {
  a.cancelReason = reason;
  a.cancelledBy = viewer.name;
  a.cancelledAt = fx.DEMO_NOW;
  a.cancelRequestedAt = undefined;
  releaseComplaints(a);
  audit('appointment.cancelled', `визит ${a.id}: ${reason}`);
}

/** Визит подтвердили по телефону: запрос на отмену, если он был, этим закрыт. */
function confirmVisit(a: Appointment) {
  a.status = 'confirmed';
  a.confirmedAt = fx.DEMO_NOW;
  a.confirmedBy = viewer.name;
  a.cancelRequestedAt = undefined;
  audit('appointment.confirmed', `визит ${a.id}`);
}

/** Жалоба остаётся с пациентом: закроется приёмом, на который его запишут. */
function releaseComplaints(a: Appointment) {
  for (const c of patientById(a.patientId).complaints) if (c.status === 'active' && c.appointmentId === a.id) c.appointmentId = undefined;
}

/** «Пришёл» от администратора и из киоска: раз пациент в клинике, просьба об отмене снята. */
function markArrived(a: Appointment) {
  a.status = 'arrived';
  a.arrivedAt = fx.DEMO_NOW;
  a.cancelRequestedAt = undefined;
  a.version += 1;
}

function clearConfirmation(a: Appointment, why: string) {
  a.status = 'booked';
  a.confirmedAt = undefined;
  a.confirmedBy = undefined;
  audit('appointment.confirmation_cleared', `визит ${a.id}: ${why}`);
}

function debtOf(patientId: string, exceptAppointmentId?: string) {
  return db.rendered
    .filter((r) => r.patientId === patientId && r.appointmentId !== exceptAppointmentId && (r.creditedAt || !isToday(r.renderedAt)))
    .reduce((s, r) => s + dueOf(r), 0);
}
/** Сегодняшнее прошедшее время разрешено: пациента без записи вносят, когда он уже сидит в клинике. */
const notPast = (start: string) => {
  if (clinicParts(start).date < fx.DEMO_TODAY) throw new ApiError('PAST_DATE', PAST_DATE_TEXT);
};
/** Визит не длиннее услуги: то же правило в backend/src/modules/schedule/appointments.service.ts. */
const assertLength = (minutes: number, serviceIds: string[], currentMin = 0) => {
  const problem = visitLengthProblem(minutes, visitLimit(serviceIds, fx.services, currentMin));
  if (problem) throw new ApiError('VALIDATION', problem);
};
/** Визит, который сейчас можно пригласить в кабинет или с которого можно снять приглашение. */
const invitable = (id: string, version: number) => {
  const a = apptById(id);
  if (a.version !== version) throw new ApiError('VERSION_CONFLICT', 'Запись уже изменил другой сотрудник. Проверьте её и повторите.');
  if (!can('appointment.arrive')) {
    require('appointment.start');
    requireOwnVisit(a);
  }
  if (a.status !== 'arrived') throw new ApiError('INVALID_STATUS', `Пригласить можно пациента в статусе «${STATUS_LABEL.arrived}».`);
  return a;
};
const isToday = (iso: string) => clinicParts(iso).date === fx.DEMO_TODAY;

const ACTIVE_PLAN: TreatmentPlan['status'][] = ['draft', 'agreed', 'in_progress'];
/** Незавершённые лечения пациента, свежие сверху. */
const activePlansOf = (patientId: string) =>
  db.plans.filter((x) => x.patientId === patientId && ACTIVE_PLAN.includes(x.status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const ownerId = () => viewer.doctorId ?? viewer.userId ?? viewer.name;
const planToEdit = (id: string) => {
  const plan = db.plans.find((p) => p.id === id);
  if (!plan) throw new ApiError('NOT_FOUND', 'План не найден.');
  if (!ACTIVE_PLAN.includes(plan.status)) throw new ApiError('PLAN_CLOSED', 'План закрыт для изменений.');
  return plan;
};
function templateTitle(title: string, list: { title: string; ownerId: string }[]) {
  const t = title.trim();
  if (!t) throw new ApiError('VALIDATION', 'Назовите шаблон.');
  if (list.some((x) => x.ownerId === ownerId() && x.title.toLowerCase() === t.toLowerCase())) throw new ApiError('VALIDATION', 'Шаблон с таким названием уже есть.');
  return t;
}
const URGENT_STAGE = 'Неотложная помощь';
const CONSULT_STAGE = 'Консультация';

function planBrief(planId: string): PlanBrief {
  const plan = db.plans.find((p) => p.id === planId)!;
  return {
    id: plan.id,
    number: plan.number,
    title: plan.title,
    doctorId: plan.doctorId,
    status: plan.status,
    doneCount: plan.items.filter((i) => i.state === 'done').length,
    itemCount: plan.items.length,
    totalKop: plan.items.reduce((s, i) => s + i.priceKop, 0),
    paidKop: db.rendered.filter((r) => r.planItemId && plan.items.some((i) => i.id === r.planItemId)).reduce((s, r) => s + r.paidKop, 0),
  };
}

/** Карточка в объёме прав: анкета — врачу и ассистенту; паспорт, документы и закрытые жалобы — всем, кроме оператора КЦ. */
function visibleCard(p: Patient): Patient {
  const card = clone(p);
  if (!can('patient.contacts.view')) Object.assign(card, { phone: '', email: undefined });
  if (!can('patient.medical.view')) Object.assign(card, { medicalAlerts: [], doctorAlerts: [], healthForm: undefined });
  if (!can('patient.card.view')) {
    Object.assign(card, {
      passport: undefined,
      passportIssued: undefined,
      address: undefined,
      inn: undefined,
      representative: card.representative && { fullName: card.representative.fullName, document: '' },
      documents: [],
      complaints: card.complaints.filter((c) => c.status === 'active'),
    });
  }
  return card;
}

/** Кто не видит контактов, видит только то, что пациент их прислал. Принять их можно: их ввёл сам пациент. */
function visibleSubmission(patientId: string) {
  const sub = clone(db.submissions[patientId]);
  if (sub && !can('patient.contacts.view')) for (const k of ['phone', 'email'] as const) if (sub.data[k]) sub.data[k] = '•••';
  return sub;
}

function upsertDoc(p: Patient, kind: PatientDocument['kind']): PatientDocument {
  let doc = p.documents.find((d) => d.kind === kind);
  if (!doc) {
    doc = { kind, scanAttached: false };
    p.documents.push(doc);
  }
  return doc;
}

const staff = createStaffMock({
  require,
  audit,
  nextId,
  delay,
  who: () => viewer.name,
  viewerUserId: () => viewer.userId,
  openWork: (doctorId) => ({
    visits: db.appointments.filter(
      (a) => a.doctorId === doctorId && (['arrived', 'in_chair'].includes(a.status) || (['booked', 'confirmed'].includes(a.status) && new Date(a.end) > new Date(fx.DEMO_NOW))),
    ).length,
    waiting: db.waitlist.filter((w) => w.doctorId === doctorId && w.status === 'waiting').length,
  }),
  hasHistory: (doctorId) =>
    db.appointments.some((a) => a.doctorId === doctorId) || db.plans.some((p) => p.doctorId === doctorId) || roster.isScheduledDoctor(doctorId),
  endShifts: (employeeId) => roster.endShifts(employeeId),
});
for (const plan of db.plans) if (plan.agreedAt) storeSigned(plan, plan.agreedAt, employeeName(plan.doctorId));

const roster = createRosterMock({
  require,
  can,
  audit,
  nextId,
  delay,
  who: () => viewer.name,
  members: staff.members,
  roomIds: fx.rooms.map((r) => r.id),
  appointments: () => db.appointments,
  patientName: (id) => shortName(patientById(id)),
  shifts,
  blocks,
  payrollClosed: (month) => payroll.isClosed(month),
});
const doctorKpi = createDoctorKpiMock({ employees: staff.doctors, shifts: () => shifts, data: () => db });
const payroll = createPayrollMock({ kpi: doctorKpi.collect, require, can, audit, nextId, delay, who: () => viewer.name, userKey: () => viewer.userId ?? viewer.name, members: staff.members, timesheets: roster.timesheets, data: () => db, services: () => fx.services });

const pricelist = createPricelistMock({ require, audit, nextId, delay, who: () => viewer.name });

const { stockUsage, financeData, ...backoffice } = createBackofficeMock({
  require,
  can,
  audit,
  nextId,
  delay,
  who: () => viewer.name,
  receipts: () => db.receipts,
  registerRoom: (r: MockReceipt) => {
    const name = cashShifts.find((x) => x.number === r.shift)?.roomName;
    return (fx.rooms.find((x) => x.name === name) ?? fx.rooms[0]!).id;
  },
  responsibles: () =>
    staff
      .members()
      .filter((e) => !e.dismissedAt && (e.position === 'assistant' || e.position === 'manager'))
      .map((e) => ({ id: e.id, name: shortNameOf(e) })),
});

const kioskAudit = (action: string, details: string) => void db.audit.push({ at: fx.DEMO_NOW, who: 'пациент в киоске', action, details });
const planOfVisit = (a: Appointment) => {
  const plan = a.planId ? db.plans.find((x) => x.id === a.planId) : undefined;
  if (!plan) throw new ApiError('NO_PLAN', 'Приём не привязан к лечению: начните его заново с выбором плана.');
  return plan;
};

/** Проверяет услуги приёма и записывает их как счёт. Прежний неоплаченный счёт этого визита заменяется. */
function billServices(a: Appointment, services: CloseEncounterInput['services']): TreatmentPlan {
  if (services.length === 0) throw new ApiError('VALIDATION', 'Добавьте оказанные услуги: без них оплату принять нельзя.');
  const p = patientById(a.patientId);
  const missing = services
    .map((s) => fx.services.find((x) => x.id === s.serviceId)!)
    .filter((s) => !isSigned(p, `ids_${consentOf(s)}`) && !a.emergencyReason);
  if (missing.length > 0) throw new ApiError('CONSENTS_MISSING', `Нет ИДС на услуги: ${missing.map((s) => s.name).join(', ')}.`);

  // ПЛН-06: оказать можно только согласованную пациентом позицию плана этого приёма.
  const plan = planOfVisit(a);
  const declined = Boolean(a.treatmentDeclinedAt);
  const isConsult = (serviceId: string) => Boolean(fx.services.find((x) => x.id === serviceId)?.consultation);
  // ПЛН-07: пациент отказался от лечения — оказать можно только консультацию.
  if (declined) {
    const notConsult = services.filter((x) => !isConsult(x.serviceId));
    if (notConsult.length > 0) throw new ApiError('TREATMENT_DECLINED', `Пациент отказался от лечения: можно только консультацию. Уберите: ${notConsult.map((x) => x.name).join(', ')}.`);
  }
  const items = services.map((s) => ({ s, item: plan.items.find((i) => i.id === s.planItemId) }));
  const outside = items.filter((x) => !x.item && !(declined && isConsult(x.s.serviceId)));
  if (outside.length > 0) {
    throw new ApiError('NOT_IN_PLAN', `Услуг нет в плане № ${plan.number}: ${outside.map((x) => x.s.name).join(', ')}. Добавьте их в план и получите подпись пациента.`);
  }
  const unsigned = items.filter((x) => x.item && !isItemAgreed(plan, x.item) && !a.emergencyReason && !(declined && isConsult(x.item.serviceId)));
  if (unsigned.length > 0) {
    throw new ApiError('PLAN_NOT_AGREED', `Пациент не подписал: ${unsigned.map((x) => x.item!.name).join(', ')}. Распечатайте план и отметьте подпись.`);
  }
  const repeated = items.filter((x) => x.item?.state === 'done');
  if (repeated.length > 0) throw new ApiError('VALIDATION', `Уже выполнено: ${repeated.map((x) => x.item!.name).join(', ')}.`);

  db.rendered.splice(0, db.rendered.length, ...db.rendered.filter((r) => r.appointmentId !== a.id));
  for (const { s, item } of items) {
    // Цена и состав — с сервера, из согласованной позиции плана или прейскуранта, а не из запроса клиента.
    const from = item ?? fx.services.find((x) => x.id === s.serviceId)!;
    db.rendered.push({
      ...clone(s),
      name: from.name,
      tooth: item?.tooth || s.tooth,
      priceKop: from.priceKop,
      includes: clone(from.includes),
      source: 'plan',
      planItemId: item?.id,
      id: nextId('rs'),
      appointmentId: a.id,
      patientId: p.id,
      paidKop: 0,
      renderedAt: fx.DEMO_NOW,
    });
  }
  return plan;
}

/** Счёт стал окончательным (оплата или закрытие приёма): позиции плана выполнены. */
function settleServices(a: Appointment) {
  const plan = planOfVisit(a);
  for (const r of db.rendered.filter((x) => x.appointmentId === a.id)) {
    let item = plan.items.find((i) => i.id === r.planItemId);
    // Консультация при отказе от лечения записывается в план отдельной позицией, чтобы факт сходился с планом.
    if (!item) {
      const svc = fx.services.find((x) => x.id === r.serviceId)!;
      if (!plan.stages.includes(CONSULT_STAGE)) plan.stages.unshift(CONSULT_STAGE);
      item = { id: nextId('pi'), stage: CONSULT_STAGE, tooth: '', serviceId: svc.id, name: svc.name, includes: svc.includes && [...svc.includes], idsKind: svc.idsKind, consultation: Boolean(svc.consultation), priceKop: svc.priceKop, state: 'planned', paidKop: 0, addedOnVisit: { appointmentId: a.id, at: fx.DEMO_NOW } };
      plan.items.push(item);
      r.planItemId = item.id;
    }
    if (item.state === 'done') continue;
    item.state = 'done';
    item.doneAt = fx.DEMO_NOW;
  }
  if (plan.status === 'agreed' && plan.items.some((x) => x.state === 'done')) plan.status = 'in_progress';
}

/** Оплата до закрытия приёма замораживает услуги. */
function servicesPaid(a: Appointment) {
  if (a.status !== 'in_chair') return;
  a.servicesPaidAt = fx.DEMO_NOW;
  settleServices(a);
  planOfVisit(a).version += 1;
  a.version += 1;
}

const billing = createBillingMock({ can, require, audit, kioskAudit, delay, nextId, who: () => viewer.name, db, cashShifts, discounts: history.discounts, patientById, apptById, view, employeeName, roomName, initials, debtOf, servicesPaid });

const patientAudit = (action: string, details: string) => void db.audit.push({ at: fx.DEMO_NOW, who: 'пациент', action, details });
const patientSide = { db, shifts, blocks, doctors: staff.doctors, nextId, delay, audit: patientAudit };
/** Кабинет пациента на сайте: те же визиты, но свой вход и свои правила. */
export const mockCabinetApi = createCabinetMock({ ...patientSide, via: VIA_SITE });

/** Приложение пациента: правила кабинета и свой сеанс. */
export const mockAppApi = createAppMock({ ...patientSide, db, via: VIA_APP });

/** Киоск в холле: приход отмечает сам пациент, по правилам администратора. */
export const mockKioskApi = createKioskMock({ ...patientSide, db, markArrived, pay: billing.kioskPay, audit: kioskAudit });

/** Касса киоска: что она приняла и какие оплаты надо проверить в банке. */
export const mockKioskCashbox = {
  async state() {
    require('payment.create');
    return delay(billing.kioskPay.cashbox());
  },
  async resolve({ id, paid }: { id: string; paid: boolean }) {
    require('payment.create');
    billing.kioskPay.resolve(id, paid);
    return delay(undefined);
  },
};
/** Демо: как ответит банк или касса киоска. */
export const setKioskDemo = billing.kioskPay.setDemo;

/** Демо: выдернуть кассу из сети, чтобы проверить КСС-07. */
export const setMockFiscalOnline = (online: boolean) => {
  db.status.fiscalOnline = online;
};

const devices = createDevicesMock({ require, audit, nextId, delay });

export const mockApi: MiniMisApi = {
  ...devices.api,
  ...staff.api,
  ...roster.api,
  ...payroll.api,
  ...pricelist.api,
  ...backoffice,
  ...billing.api,
  ...createReportsMock({
    require,
    can,
    audit,
    delay,
    viewerDoctorId: () => viewer.doctorId,
    employees: staff.doctors,
    rooms: () => fx.rooms,
    services: () => fx.services,
    shifts: () => shifts,
    cashShifts: () => cashShifts,
    data: () => db,
    debtOf,
    stockUsage,
    discounts: billing.discounts,
    finance: financeData,
    doctorKpi: doctorKpi.report,
    kpi: doctorKpi.collect,
  }),

  async directory() {
    return delay({
      rooms: fx.rooms,
      employees: staff.doctors(),
      services: fx.services,
      discountPresets: billing.presets(),
      icd10: fx.icd10,
      diarySnippets: fx.diarySnippets,
      clinicAddress: fx.clinicAddress,
      markers: fx.markers,
      bookingScript: fx.bookingScript,
      ...pricelist.lists(),
    });
  },

  async day(date) {
    return delay({
      date,
      appointments: db.appointments.filter((a) => clinicParts(a.start).date === date).map(view),
      shifts: shifts.filter((s) => clinicParts(s.start).date === date),
      blocks: blocks.filter((b) => clinicParts(b.start).date === date),
    });
  },

  async range(from, to) {
    require('schedule.view');
    const out = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(await mockApi.day(d));
    return out;
  },

  async load(from, to, filter) {
    require('schedule.view');
    const doctorOk = (doctorId: string) => {
      if (filter.doctorId && doctorId !== filter.doctorId) return false;
      if (filter.specialty && staff.doctors().find((e) => e.id === doctorId)?.specialty !== filter.specialty) return false;
      return true;
    };
    const roomOk = (roomId: string) => !filter.roomId || roomId === filter.roomId;
    const out = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const sh = shifts.filter((x) => clinicParts(x.start).date === date && doctorOk(x.doctorId) && roomOk(x.roomId));
      const ap = db.appointments.filter((a) => clinicParts(a.start).date === date && holdsSlot(a) && doctorOk(a.doctorId) && roomOk(a.roomId));
      out.push({
        date,
        shiftMin: sh.reduce((n, x) => n + durationMin(x.start, x.end), 0),
        busyMin: ap.reduce((n, a) => n + durationMin(a.start, a.end), 0),
        visits: ap.length,
      });
    }
    return delay(out);
  },

  async board() {
    if (!devices.isBoard()) require('appointment.arrive');
    const mine = <T extends { start: string }>(list: T[]) => list.filter((x) => isToday(x.start));
    return delay(buildBoard({ now: fx.DEMO_NOW, rooms: fx.rooms, doctors: staff.doctors(), appointments: mine(db.appointments), shifts: mine(shifts) }));
  },

  async invite(id, version) {
    const a = invitable(id, version);
    if (!isToday(a.start)) throw new ApiError('INVALID_STATUS', 'Пригласить можно только в день визита.');
    const sameRoom = db.appointments.filter((x) => x.id !== a.id && x.roomId === a.roomId && isToday(x.start));
    if (sameRoom.some((x) => x.status === 'in_chair')) throw new ApiError('ROOM_BUSY', 'В кабинете ещё идёт приём. Закройте его, затем приглашайте следующего пациента.');
    // В кабинет приглашён кто-то один: прежнее приглашение снимается.
    for (const x of sameRoom.filter((y) => y.called)) {
      x.called = undefined;
      x.version += 1;
    }
    a.version += 1;
    a.called = { at: fx.DEMO_NOW, seq: a.version };
    audit('appointment.invited', `визит ${a.id}, ${roomName(a.roomId)}`);
    return delay(undefined);
  },

  async cancelInvite(id, version) {
    const a = invitable(id, version);
    a.called = undefined;
    a.version += 1;
    audit('appointment.invite_cancelled', `визит ${a.id}`);
    return delay(undefined);
  },

  async acknowledgeScript(appointmentId, version) {
    require('appointment.create');
    apptById(appointmentId);
    audit('script.acknowledged', `визит ${appointmentId}, шаблон v${version}`);
    return delay(undefined);
  },

  async cancelRequests() {
    require('appointment.manage');
    return delay(
      db.appointments
        .filter((a) => a.cancelRequestedAt && MOVABLE_STATUSES.includes(a.status) && clinicParts(a.start).date >= fx.DEMO_TODAY)
        .sort((x, y) => x.start.localeCompare(y.start))
        .map(view),
    );
  },

  async appointment(id) {
    return delay(view(apptById(id)));
  },

  async setStatus(id, to, version, reason, waitlist) {
    const a = apptById(id);
    if (a.version !== version) throw new ApiError('VERSION_CONFLICT', 'Запись уже изменил другой сотрудник. Проверьте её и повторите.');
    if (to === 'in_chair') throw new ApiError('USE_START_VISIT', '«В кресле» ставится кнопкой «Начать приём».');
    if (to === 'completed') throw new ApiError('USE_CLOSE_ENCOUNTER', '«Завершён» ставится закрытием приёма.');
    const step = (TRANSITIONS[a.status] ?? []).find((t) => t.to === to);
    if (!step) throw new ApiError('INVALID_STATUS', `Визит уже в статусе «${STATUS_LABEL[a.status]}».`);
    if (!canTransition(a.status, to, can)) throw new ApiError('PERMISSION_DENIED', 'Недостаточно прав для этого действия.');
    if (to === 'booked' && UNDOABLE_STATUSES.includes(a.status)) {
      if (!canUndoArrival(a, fx.DEMO_TODAY, can)) throw new ApiError('INVALID_STATUS', 'Вернуть отметку можно только в день визита.');
      if (a.status === 'no_show') {
        const taken = db.appointments.some((x) => x.id !== a.id && holdsSlot(x) && (x.roomId === a.roomId || x.doctorId === a.doctorId) && x.start < a.end && a.start < x.end);
        if (taken) throw new ApiError('APPOINTMENT_OVERLAP', 'Время визита уже отдали другому пациенту. Запишите пациента заново.');
        const waiting = patientById(a.patientId).complaints.filter((c) => c.status === 'active' && !c.appointmentId).at(-1);
        if (waiting) waiting.appointmentId = a.id;
      }
      audit('appointment.arrival_undone', `визит ${a.id}: отметка «${STATUS_LABEL[a.status]}» снята`);
      a.status = a.confirmedAt ? 'confirmed' : 'booked';
      a.arrivedAt = undefined;
      a.arrivedVia = undefined;
      a.called = undefined;
      a.version += 1;
      return delay(undefined);
    }
    if ((to === 'confirmed' || to === 'booked') && !canChangeConfirmation(a, fx.DEMO_NOW, can)) {
      throw new ApiError('INVALID_STATUS', 'Время визита уже наступило: отметьте «Пришёл» или «Не пришёл».');
    }
    if (to === 'no_show' && new Date(a.start) > new Date(fx.DEMO_NOW)) {
      throw new ApiError('INVALID_STATUS', 'Время визита ещё не наступило: «Не пришёл» отмечают после его начала.');
    }
    if (to === 'arrived') {
      markArrived(a);
      return delay(undefined);
    }
    if (to === 'no_show') {
      releaseComplaints(a);
      a.cancelRequestedAt = undefined;
    }
    if (to === 'confirmed') confirmVisit(a);
    if (to === 'booked') clearConfirmation(a, 'отметка снята');
    if (to === 'cancelled') {
      if (!reason) throw new ApiError('VALIDATION', 'Укажите причину отмены.');
      if (waitlist) {
        require('appointment.create');
        checkWaitlist(waitlist);
        if (db.waitlist.some((w) => w.status === 'waiting' && w.patientId === a.patientId && w.specialty === waitlist.specialty)) {
          throw new ApiError('ALREADY_WAITING', 'Пациент уже ждёт в листе ожидания к этой специализации.');
        }
        const { taskType, specialty, doctorId, date, note } = waitlist;
        const w: WaitlistEntry = {
          id: nextId('w'),
          patientId: a.patientId,
          taskType,
          specialty,
          doctorId,
          date,
          note,
          cancelledVisit: { appointmentId: a.id, title: a.title, start: a.start },
          status: 'waiting',
          createdAt: fx.DEMO_NOW,
          createdBy: viewer.name,
        };
        db.waitlist.push(w);
        audit('waitlist.added', `визит ${a.id} отменён, запись листа ${w.id}`);
      }
      cancel(a, reason);
    }
    a.status = to;
    a.version += 1;
    return delay(undefined);
  },

  async resolveCancelRequest(id, accept) {
    require('appointment.manage');
    const a = apptById(id);
    if (!a.cancelRequestedAt) throw new ApiError('INVALID_STATUS', 'Запрос на отмену уже обработан.');
    if (accept) {
      a.status = 'cancelled';
      cancel(a, 'Просьба пациента');
    } else if (canChangeConfirmation(a, fx.DEMO_NOW, can)) {
      // «Пациент придёт» — это и есть подтверждение, второй раз звонить не нужно.
      confirmVisit(a);
    }
    a.cancelRequestedAt = undefined;
    a.version += 1;
    return delay(undefined);
  },

  async freeDays({ from, to, durationMin, specialty, doctorId, movingId }) {
    require('appointment.create');
    if (!(durationMin > 0) || to < from) throw new ApiError('VALIDATION', 'Проверьте период и длительность.');
    const moving = movingId ? apptById(movingId) : undefined;
    const doctors = new Set(
      staff
        .doctors()
        .filter((e) => !e.dismissed && (!doctorId || e.id === doctorId) && (!specialty || e.specialty === specialty))
        .map((e) => e.id),
    );
    const out = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const onDay = (x: { start: string }) => x.start.startsWith(date);
      out.push(
        date < fx.DEMO_TODAY
          ? { date, working: false, slots: [], capacity: 0 }
          : freeDay(date, durationMin, fx.DEMO_NOW, db.appointments.filter(onDay), shifts.filter((x) => onDay(x) && doctors.has(x.doctorId)), blocks.filter(onDay), moving),
      );
    }
    return delay(out);
  },

  async createAppointment(input) {
    require('appointment.create');
    if (!input.planId && input.serviceIds.some((id) => !fx.services.some((x) => x.id === id && !x.archived))) {
      throw new ApiError('VALIDATION', 'Услуги нет в действующем прейскуранте. Выберите другую.');
    }
    if (!pricelist.lists().leadSources.includes(input.source)) throw new ApiError('VALIDATION', 'Выберите источник из списка.');
    notPast(input.start);
    assertLength(input.durationMin, input.serviceIds);
    const waiting = input.waitlistId ? db.waitlist.find((x) => x.id === input.waitlistId) : undefined;
    if (input.waitlistId && waiting?.status !== 'waiting') {
      throw new ApiError('WAITLIST_CLOSED', 'Пациента уже записали или сняли с листа ожидания. Обновите лист.');
    }
    const others = db.appointments.filter((a) => clinicParts(a.start).date === clinicParts(input.start).date);
    const check = checkSlot({ roomId: input.roomId, start: input.start, durationMin: input.durationMin }, others, shifts, blocks);
    if (check.problems.length > 0 || !check.shift) {
      throw new ApiError(check.problems[0]?.code ?? 'NO_SHIFT', check.problems[0]?.message ?? 'Слот недоступен.');
    }
    const p = patientById(input.patientId);
    const firstVisit = !db.appointments.some((a) => a.patientId === p.id && a.status === 'completed');
    const a: Appointment = {
      id: nextId('a'),
      patientId: input.patientId,
      doctorId: check.shift.doctorId,
      roomId: input.roomId,
      start: input.start,
      end: addMinutes(input.start, input.durationMin),
      status: 'booked',
      title: input.title,
      serviceIds: input.serviceIds,
      source: input.source,
      firstVisit,
      createdBy: viewer.name,
      planId: input.planId && db.plans.some((x) => x.id === input.planId && x.patientId === p.id) ? input.planId : undefined,
      version: 1,
    };
    db.appointments.push(a);
    audit('appointment.created', `визит ${a.id}, пациент ${p.id}`);
    if (input.complaint?.text.trim()) {
      p.complaints.push({
        id: nextId('c'),
        text: input.complaint.text.trim(),
        status: 'active',
        createdAt: fx.DEMO_NOW,
        createdBy: viewer.name,
        appointmentId: a.id,
      });
      audit('complaint.created', `пациент ${p.id}, визит ${a.id}`);
    } else {
      // Жалоба, принятая раньше (например, в листе ожидания), закроется этим приёмом.
      const open = p.complaints.find((c) => c.status === 'active' && !c.appointmentId);
      if (open) open.appointmentId = a.id;
    }
    if (waiting) {
      waiting.status = 'booked';
      waiting.appointmentId = a.id;
      waiting.closed = { at: fx.DEMO_NOW, by: viewer.name };
    }
    return delay(clone(a));
  },

  async reschedule(id, roomId, start, minutes, version, reason) {
    require('appointment.manage');
    const a = apptById(id);
    if (a.version !== version) throw new ApiError('VERSION_CONFLICT', 'Запись уже изменил другой сотрудник. Проверьте её и повторите.');
    if (!MOVABLE_STATUSES.includes(a.status)) throw new ApiError('INVALID_STATUS', `Визит в статусе «${STATUS_LABEL[a.status]}» перенести нельзя.`);
    notPast(start);
    assertLength(minutes, a.serviceIds, durationMin(a.start, a.end));
    const check = checkSlot({ roomId, start, durationMin: minutes, ignoreAppointmentId: id }, db.appointments, shifts, blocks);
    if (check.problems.length > 0 || !check.shift) {
      throw new ApiError(check.problems[0]?.code ?? 'NO_SHIFT', check.problems[0]?.message ?? 'Слот недоступен.');
    }
    if (!reason) throw new ApiError('VALIDATION', 'Укажите причину переноса.');
    a.reschedules = [...(a.reschedules ?? []), { at: fx.DEMO_NOW, fromStart: a.start, toStart: start, reason, who: viewer.name }];
    audit('appointment.rescheduled', `визит ${a.id}: ${a.start} → ${start}, ${reason}`);
    // Пациент подтверждал прежнее время, к новому это не относится.
    if (a.status === 'confirmed' && a.start !== start) clearConfirmation(a, 'визит перенесён');
    // И отменить просил его же.
    if (a.start !== start) a.cancelRequestedAt = undefined;
    a.roomId = roomId;
    a.doctorId = check.shift.doctorId;
    a.start = start;
    a.end = addMinutes(start, minutes);
    a.version += 1;
    return delay(undefined);
  },

  async searchPatients(q) {
    require('patient.view');
    const needle = q.trim().toLowerCase();
    const digits = needle.replace(/\D/g, '');
    const list = db.patients
      .filter((p) => {
        if (!needle) return true;
        if (can('patient.contacts.view') && digits.length >= 2 && p.phone.replace(/\D/g, '').includes(digits)) return true;
        return fullName(p).toLowerCase().includes(needle);
      })
      .slice(0, 50)
      .map((p) => ({
        id: p.id,
        fullName: fullName(p),
        phone: can('patient.contacts.view') ? p.phone : '',
        birthDate: p.birthDate,
        debtKop: debtOf(p.id),
        advanceKop: p.advanceKop,
        cardNo: p.cardNo,
        markers: markersOf(p),
        activeComplaint: activeComplaint(p),
      }));
    return delay(list);
  },

  async patientSummary(id) {
    require('patient.view');
    const p = patientById(id);
    return delay({
      submission: can('patient.edit') ? visibleSubmission(id) : undefined,
      emailHint: p.email && hideEmail(p.email),
      patient: visibleCard(p),
      markers: markersOf(p),
      hasMedicalAlert: can('patient.card.view') && p.medicalAlerts.length > 0,
      debtKop: debtOf(id),
      advanceKop: p.advanceKop,
      activePlans: (can('plan.view') ? activePlansOf(id) : []).map((x) => planBrief(x.id)),
      upcoming: db.appointments
        .filter((a) => a.patientId === id && new Date(a.start) >= new Date(fx.DEMO_NOW) && holdsSlot(a) && a.status !== 'completed')
        .sort((a, b) => a.start.localeCompare(b.start))
        .map(view),
    });
  },

  async visitsOf(patientId) {
    require('patient.view');
    patientById(patientId);
    return delay(
      db.appointments
        .filter((a) => a.patientId === patientId)
        .sort((a, b) => b.start.localeCompare(a.start))
        .map(view),
    );
  },

  async timeline(id) {
    require('patient.card.view');
    const p = patientById(id);
    const events: TimelineEvent[] = [];
    for (const a of db.appointments.filter((x) => x.patientId === id && x.status === 'completed')) {
      const rs = db.rendered.filter((r) => r.appointmentId === a.id);
      events.push({
        id: `v-${a.id}`,
        at: a.closedAt ?? a.end,
        type: 'visit',
        text: `${a.title} · ${rs.length} усл. · приём закрыт`,
        who: employeeName(a.doctorId),
        amountKop: rs.reduce((s, r) => s + amountOf(r), 0),
      });
    }
    for (const a of db.appointments.filter((x) => x.patientId === id)) {
      for (const r of a.reschedules ?? []) {
        events.push({
          id: `rs-${a.id}-${r.at}-${r.toStart}`,
          at: r.at,
          type: 'visit',
          text: `Перенесён с ${formatDate(r.fromStart)} ${hhmm(r.fromStart)} на ${formatDate(r.toStart)} ${hhmm(r.toStart)} · причина: ${r.reason.toLowerCase()}`,
          who: r.who ?? 'Администратор',
          muted: true,
        });
      }
    }
    for (const r of db.receipts.filter((x) => x.patientId === id)) {
      const paid = (r.refund ? -1 : 1) * r.tenders.reduce((s, t) => s + t.amountKop, 0);
      events.push({
        id: `r-${r.id}`,
        at: r.createdAt,
        type: 'payment',
        text: `${r.refund ? 'Возврат, чек' : 'Чек'} № ${r.number}: ${[...new Set(r.lines.map((l) => `«${l.attribute}»`))].join(', ')}`,
        who: 'Администратор',
        amountKop: paid,
      });
    }
    for (const plan of db.plans.filter((x) => x.patientId === id)) {
      for (const v of plan.signed) {
        events.push({
          id: `pl-${plan.id}-${v.revision}`,
          at: v.signedAt,
          type: 'plan',
          text: `План лечения № ${plan.number} «${plan.title}»: ${v.revision === 1 ? 'смета подписана пациентом' : `подписано изменение, версия ${v.revision}`}`,
          // Смету подписывали у того врача, который вёл план тогда.
          who: shortOf(db.signed.find((x) => x.planId === plan.id && x.estimate.revision === v.revision)!.estimate.doctorName),
          amountKop: v.totalKop,
        });
      }
    }
    for (const d of p.documents.filter((x) => x.signedAt)) {
      const label = d.kind.startsWith('ids_') ? `ИДС: ${IDS_LABEL[d.kind.slice(4) as keyof typeof IDS_LABEL]}` : d.kind;
      events.push({
        id: `d-${d.kind}`,
        at: d.signedAt!,
        type: 'document',
        text: `${docName(label)} · подписан${d.scanAttached ? ', скан' : ', скана нет'}`,
        who: d.signedBy ?? 'Администратор',
      });
    }
    return delay(events.sort((a, b) => b.at.localeCompare(a.at)));
  },

  async createPatient(input) {
    require('appointment.create');
    const digits = input.phone.replace(/\D/g, '');
    const key = (p: Pick<Patient, 'lastName' | 'firstName' | 'birthDate'>) => `${p.lastName} ${p.firstName} ${p.birthDate}`.toLowerCase().replaceAll('ё', 'е');
    const samePhone = (p: Patient) => p.phone.replace(/\D/g, '') === digits;
    const dup = db.patients.find((p) => key(p) === key(input)) ?? db.patients.find(samePhone);
    if (dup && !input.force) {
      throw new ApiError('POSSIBLE_DUPLICATE', samePhone(dup) ? 'Этот телефон уже есть у другого пациента.' : 'Пациент с таким ФИО и датой рождения уже есть.', {
        reason: samePhone(dup) ? 'phone' : 'person',
        patientId: dup.id,
        name: initials(dup),
        birthDate: formatDate(dup.birthDate),
      });
    }
    const p: Patient = {
      id: nextId('p'),
      lastName: input.lastName,
      firstName: input.firstName,
      middleName: input.middleName,
      birthDate: input.birthDate,
      phone: input.phone,
      sex: '',
      cardNo: String(db.seq).padStart(6, '0'),
      source: '',
      createdAt: fx.DEMO_NOW,
      medicalAlerts: [],
      doctorAlerts: [],
      markers: [],
      complaints: [],
      reminderChannel: null,
      documents: [],
      advanceKop: 0,
    };
    db.patients.push(p);
    audit('patient.created', `пациент ${p.id}`);
    return delay(clone(p));
  },

  async updatePatient(id, patch) {
    require('patient.edit');
    if ('phone' in patch || 'email' in patch) require('patient.contacts.view');
    const p = patientById(id);
    // Те же проверки, что на сервере: backend/src/modules/patients/patients.dto.ts.
    if (patch.lastName !== undefined && !patch.lastName.trim()) throw new ApiError('VALIDATION', 'Укажите фамилию.');
    if (patch.firstName !== undefined && !patch.firstName.trim()) throw new ApiError('VALIDATION', 'Укажите имя.');
    const phone = patch.phone === undefined ? null : phoneError(patch.phone);
    if (phone) throw new ApiError('VALIDATION', phone);
    const birth = patch.birthDate === undefined ? null : checkBirthDate(formatDate(patch.birthDate), fx.DEMO_TODAY);
    if (birth && 'error' in birth) throw new ApiError('VALIDATION', birth.error);
    const next = { ...patch, ...(patch.representative === null && { representative: undefined }) };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => JSON.stringify(next[k] || undefined) !== JSON.stringify(p[k] || undefined));
    if (changed.length === 0) return delay(undefined);
    Object.assign(p, Object.fromEntries(changed.map((k) => [k, next[k]])));
    // В журнал идут только названия полей: паспорт и ИНН туда не пишем.
    audit('patient.updated', `пациент ${p.id}: ${changed.join(', ')}`);
    return delay(undefined);
  },

  async setMarkers(patientId, markers) {
    require('patient.edit');
    // Врач и ассистент правят данные и документы, но не маркеры: их ставит тот, кто ведёт запись.
    require('appointment.manage');
    const p = patientById(patientId);
    const manual = new Set(fx.markers.filter((m) => !m.system).map((m) => m.code));
    const bad = markers.find((m) => !manual.has(m));
    if (bad) throw new ApiError('VALIDATION', 'Системный маркер ставит только система.');
    p.markers = [...new Set(markers)];
    audit('patient.markers', `пациент ${p.id}: ${p.markers.join(', ') || 'нет'}`);
    return delay(undefined);
  },

  async addComplaint(patientId, text) {
    require('patient.view');
    requireComplaintAccess();
    const p = patientById(patientId);
    if (!text.trim()) throw new ApiError('VALIDATION', 'Опишите жалобу.');
    const c = { id: nextId('c'), text: text.trim(), status: 'active' as const, createdAt: fx.DEMO_NOW, createdBy: viewer.name };
    p.complaints.push(c);
    audit('complaint.created', `пациент ${p.id}`);
    return delay(clone(c));
  },

  async resolveComplaint(patientId, complaintId, reason) {
    require('patient.card.view');
    requireComplaintAccess();
    const p = patientById(patientId);
    const c = p.complaints.find((x) => x.id === complaintId);
    if (!c) throw new ApiError('NOT_FOUND', 'Жалоба не найдена.');
    if (!reason.trim()) throw new ApiError('VALIDATION', 'Укажите, почему жалоба закрыта.');
    c.status = 'resolved';
    c.resolvedAt = fx.DEMO_NOW;
    c.resolveReason = reason.trim();
    audit('complaint.resolved', `пациент ${p.id}: ${c.resolveReason}`);
    return delay(undefined);
  },

  async waitlist({ scope = 'open', patientId } = {}) {
    require('appointment.create');
    const items: WaitlistItem[] = db.waitlist
      .filter((w) => (scope === 'all' || (w.status === 'waiting') === (scope === 'open')) && (!patientId || w.patientId === patientId))
      .map((w) => {
        const p = patientById(w.patientId);
        // Визит из листа могли перенести: показываем его нынешнее время.
        const visit = db.appointments.find((a) => a.id === w.appointmentId);
        const closed = w.closed && { ...w.closed, visit: visit && { appointmentId: visit.id, title: visit.title, start: visit.start } };
        return { ...clone(w), closed, patientName: fullName(p), patientPhone: p.phone, doctorName: w.doctorId ? employeeName(w.doctorId) : undefined, markers: markersOf(p) };
      })
      .sort(
        (x, y) =>
          Number(x.status !== 'waiting') - Number(y.status !== 'waiting') ||
          (y.closed?.at ?? '').localeCompare(x.closed?.at ?? '') ||
          x.date.localeCompare(y.date) ||
          x.createdAt.localeCompare(y.createdAt),
      );
    return delay(items);
  },

  async addToWaitlist(input) {
    require('appointment.create');
    patientById(input.patientId);
    checkWaitlist(input);
    const w = { ...clone(input), id: nextId('w'), status: 'waiting' as const, createdAt: fx.DEMO_NOW, createdBy: viewer.name };
    db.waitlist.push(w);
    return delay(clone(w));
  },

  async moveWaitlistDate(id, date) {
    require('appointment.create');
    const w = waitingById(id);
    checkWaitDate(date);
    if (w.date === date) return delay(undefined);
    audit('waitlist.moved', `запись листа ${w.id}: ${w.date} → ${date}`);
    w.date = date;
    return delay(undefined);
  },

  async removeFromWaitlist(id, reason, comment) {
    require('appointment.create');
    const w = waitingById(id);
    if (!pricelist.lists().waitlistRemoveReasons.includes(reason)) throw new ApiError('VALIDATION', 'Выберите причину из списка.');
    const text = comment?.trim() || undefined;
    checkNote(text);
    if (reason === OTHER_REASON && !text) throw new ApiError('VALIDATION', 'Причина «Другое»: напишите в комментарии, что случилось.');
    w.status = 'removed';
    w.closed = { at: fx.DEMO_NOW, by: viewer.name, reason, comment: text };
    audit('waitlist.removed', `запись листа ${w.id}: ${reason}`);
    return delay(undefined);
  },

  async markDocument(patientId, kind, action) {
    const p = patientById(patientId);
    if (kind.startsWith('ids_') && action === 'sign') {
      // Условие 1 повторного ревью: ИДС подписывается у врача после разъяснения.
      require('consent.ids.sign');
    } else {
      require('patient.edit');
    }
    if (kind === 'health_form') throw new ApiError('VALIDATION', 'Этот документ так не отмечается.');
    if (action === 'scan' && !isSigned(p, kind)) throw new ApiError('INVALID_STATUS', 'Сначала отметьте, что документ подписан.');
    const doc = upsertDoc(p, kind);
    if (action === 'sign') {
      doc.signedAt = fx.DEMO_NOW;
      doc.signedBy = viewer.name;
    }
    if (action === 'scan') doc.scanAttached = true;
    if (kind === 'reminders_consent' && action === 'sign' && !p.reminderChannel) p.reminderChannel = 'sms';
    return delay(undefined);
  },

  async saveHealthForm(patientId, answers) {
    require('health_form.edit');
    const p = patientById(patientId);
    const errors = validateAnswers(answers, p.sex);
    if (Object.keys(errors).length > 0) {
      throw new ApiError('VALIDATION', 'Ответьте на все вопросы анкеты и уточните ответы «да».', errors);
    }
    const allowed = new Set(questionsFor(p.sex).map((q) => q.id));
    const clean = Object.fromEntries(Object.entries(answers).filter(([k]) => allowed.has(k as never)));
    // Врач заполняет вместе с пациентом: ответы сразу считаются подтверждёнными.
    p.healthForm = { version: (p.healthForm?.version ?? 0) + 1, answers: clone(clean), filledAt: fx.DEMO_NOW, source: 'doctor', filledBy: viewer.name, confirmedAt: fx.DEMO_NOW, confirmedBy: viewer.name };
    syncHealthForm(p);
    audit('health_form.save', `${shortName(p)}: проблем ${p.medicalAlerts.length}`);
    return delay(undefined);
  },

  async addDoctorAlert(patientId, text) {
    require('health_form.edit');
    const p = patientById(patientId);
    if (!text.trim()) throw new ApiError('VALIDATION', 'Опишите предупреждение.');
    const alert = { id: nextId('al'), text: text.trim(), createdAt: fx.DEMO_NOW, createdBy: viewer.name };
    p.doctorAlerts.push(alert);
    syncHealthForm(p);
    audit('alert.created', shortName(p));
    return delay(clone(alert));
  },

  async removeDoctorAlert(patientId, alertId, reason) {
    require('health_form.edit');
    const p = patientById(patientId);
    if (!reason.trim()) throw new ApiError('VALIDATION', 'Укажите, почему предупреждение снято.');
    if (!p.doctorAlerts.some((a) => a.id === alertId)) throw new ApiError('NOT_FOUND', 'Предупреждение не найдено или уже снято.');
    p.doctorAlerts = p.doctorAlerts.filter((a) => a.id !== alertId);
    syncHealthForm(p);
    audit('alert.removed', `${shortName(p)}: ${reason.trim()}`);
    return delay(undefined);
  },

  async reviewSubmission(patientId, submissionId, accept, note) {
    require('patient.edit');
    const p = patientById(patientId);
    const s = db.submissions[patientId];
    if (s?.id !== submissionId) throw new ApiError('INVALID_STATUS', 'Эти данные уже проверил другой сотрудник. Обновите экран.');
    if (accept.length === 0 && !note?.trim()) throw new ApiError('VALIDATION', 'Укажите, почему данные отклонены.');
    Object.assign(p, Object.fromEntries(accept.map((k) => [k, s.data[k] ?? undefined])));
    delete db.submissions[patientId];
    audit('submission.reviewed', `${shortName(p)}: принято полей ${accept.length}`);
    return delay(undefined);
  },

  async confirmHealthForm(patientId, version) {
    require('health_form.edit');
    const p = patientById(patientId);
    if (!p.healthForm) throw new ApiError('NOT_FOUND', 'Анкета здоровья ещё не заполнена.');
    if (p.healthForm.version !== version) throw new ApiError('VERSION_CONFLICT', 'Анкету заполнили заново. Проверьте новые ответы и подтвердите ещё раз.');
    p.healthForm.confirmedAt = fx.DEMO_NOW;
    p.healthForm.confirmedBy = viewer.name;
    audit('health_form.confirm', shortName(p));
    return delay(undefined);
  },

  async stopReminders(patientId) {
    require('patient.edit');
    const p = patientById(patientId);
    p.reminderChannel = null;
    audit('reminders.stop', shortName(p));
    return delay(undefined);
  },

  async sendHealthFormLink(patientId) {
    require('patient.edit');
    const p = patientById(patientId);
    // Сам факт сообщения от клиники — врачебная тайна: без согласия на напоминания ссылку не шлём.
    if (!p.reminderChannel) {
      throw new ApiError('NO_CONSENT', 'Нет согласия на напоминания. Анкету заполнит врач на приёме.');
    }
    // Шлюз недоступен — сообщение ждёт в очереди, как напоминания.
    db.log.unshift({ id: nextId('n'), at: fx.DEMO_NOW, patientName: shortName(p), kind: 'Ссылка на анкету здоровья', channel: p.reminderChannel, status: 'delivered' });
    audit('health_form.link', shortName(p));
    return delay(undefined);
  },

  async doctorDay(doctorId, date) {
    require('doctor.day');
    return delay(
      db.appointments
        .filter((a) => a.doctorId === doctorId && clinicParts(a.start).date === date)
        .sort((a, b) => a.start.localeCompare(b.start))
        .map(view),
    );
  },

  async startVisit(appointmentId, treatment, emergencyReason) {
    require('appointment.start');
    const a = apptById(appointmentId);
    requireOwnVisit(a);
    if (a.status !== 'arrived') throw new ApiError('INVALID_STATUS', 'Начать приём можно только после отметки «Пришёл».');
    const p = patientById(a.patientId);
    const gate = startGate(p, fx.services.filter((s) => a.serviceIds.includes(s.id)), a.firstVisit);
    const emergency = emergencyReason?.trim() || undefined;
    if (gate.some((g) => !g.ok) && !emergency) {
      throw new ApiError('CONSENTS_MISSING', `Нет документов: ${gate.filter((g) => !g.ok).map((g) => g.label).join(', ')}.`);
    }

    // ПЛН-05: приём всегда идёт в рамках лечения — выбранного плана или нового.
    let plan: TreatmentPlan;
    let next: 'plan' | 'visit';
    if (treatment.kind === 'plan') {
      const found = db.plans.find((x) => x.id === treatment.planId);
      if (!found || found.patientId !== p.id) throw new ApiError('NOT_FOUND', 'План не найден у этого пациента.');
      if (!ACTIVE_PLAN.includes(found.status)) throw new ApiError('PLAN_CLOSED', `План № ${found.number} ${found.status === 'completed' ? 'завершён' : 'отменён'}: начните новое лечение.`);
      if (found.doctorId !== a.doctorId) throw new ApiError('NOT_TREATING_DOCTOR', `План № ${found.number} ведёт ${employeeName(found.doctorId)}. Начните новое лечение или попросите управляющую передать план.`);
      plan = found;
      next = 'visit';
    } else {
      const title = treatment.title.trim();
      if (title.length < 3) throw new ApiError('VALIDATION', 'Назовите лечение: например, «Лечение 36».');
      const fast = Boolean(emergency);
      // Услуги из записи становятся первыми позициями плана: консультация, «Эндо 26» и т. п.
      const stage = fast ? URGENT_STAGE : FIRST_STAGE;
      plan = {
        id: nextId('plan-'),
        number: Math.max(0, ...db.plans.map((x) => x.number)) + 1,
        title,
        patientId: p.id,
        doctorId: a.doctorId,
        createdAt: fx.DEMO_NOW,
        status: 'draft',
        stages: [stage],
        items: fast
          ? []
          : a.serviceIds.map((sid) => {
              const svc = fx.services.find((x) => x.id === sid)!;
              return { id: nextId('pi'), stage, tooth: '', serviceId: svc.id, name: svc.name, includes: svc.includes && [...svc.includes], idsKind: svc.idsKind, consultation: Boolean(svc.consultation), priceKop: svc.priceKop, state: 'planned' as const, paidKop: 0 };
            }),
        version: 1,
        signed: [],
      };
      db.plans.push(plan);
      // Экстренный приём без согласия: помощь сразу, план врач заполняет по ходу.
      next = fast ? 'visit' : 'plan';
    }
    a.planId = plan.id;
    a.status = 'in_chair';
    a.startedAt = fx.DEMO_NOW;
    a.called = undefined;
    a.emergencyReason = emergency;
    a.version += 1;
    db.audit.push({ at: fx.DEMO_NOW, who: viewer.name, action: 'visit.start', details: `${a.id}: ${treatment.kind === 'plan' ? 'в рамках' : 'новое лечение,'} план № ${plan.number}` });
    return delay({ planId: plan.id, next });
  },

  async encounter(appointmentId) {
    require('patient.medical.view');
    const a = apptById(appointmentId);
    const p = patientById(a.patientId);
    const enc =
      db.encounters.find((e) => e.appointmentId === appointmentId) ??
      ({
        appointmentId,
        // Жалоба со слов пациента при записи — черновик для врача (замечание 4).
        complaints: p.complaints.find((c) => c.status === 'active' && c.appointmentId === appointmentId)?.text ?? '',
        anamnesis: '',
        objective: '',
        treatment: '',
        recommendations: '',
        diagnoses: [],
        recallWeeks: null,
        versions: 0,
      } satisfies Encounter);
    const plan = a.planId ? db.plans.find((x) => x.id === a.planId) : undefined;
    return delay({
      appointment: view(a),
      encounter: clone(enc),
      services: clone(db.rendered.filter((r) => r.appointmentId === appointmentId)),
      charts: clone(db.charts.filter((c) => c.patientId === p.id).sort((x, y) => y.takenAt.localeCompare(x.takenAt))),
      medicalAlerts: clone(p.medicalAlerts),
      plan: plan ? clone(plan) : undefined,
    });
  },

  async saveDraft(appointmentId, encounter) {
    require('encounter.edit');
    requireOwnVisit(apptById(appointmentId));
    const i = db.encounters.findIndex((e) => e.appointmentId === appointmentId);
    const saved = { ...clone(encounter), draftSavedAt: fx.DEMO_NOW };
    if (i >= 0) db.encounters[i] = saved;
    else db.encounters.push(saved);
    return delay(fx.DEMO_NOW);
  },

  async billEncounter({ appointmentId, services }) {
    require('payment.create');
    const a = apptById(appointmentId);
    requireOwnVisit(a);
    if (a.status !== 'in_chair') throw new ApiError('INVALID_STATUS', 'Приём уже закрыт. Обновите экран.');
    if (a.servicesPaidAt) throw new ApiError('SERVICES_PAID', 'Услуги приёма уже оплачены, изменить их нельзя.');
    if (a.postponedAt) throw new ApiError('INVALID_STATUS', 'Приём отложен. Продолжите его, чтобы принять оплату.');
    billServices(a, services);
    return delay(undefined);
  },

  async closeEncounter({ appointmentId, encounter, services }) {
    require('encounter.edit');
    const a = apptById(appointmentId);
    requireOwnVisit(a);
    if (a.status !== 'in_chair') throw new ApiError('INVALID_STATUS', 'Закрыть можно только начатый приём.');
    if (a.postponedAt) throw new ApiError('INVALID_STATUS', 'Приём отложен. Продолжите его, чтобы закрыть.');
    if (encounter.diagnoses.length === 0) throw new ApiError('VALIDATION', 'Укажите диагноз по МКБ-10.');
    if (!encounter.treatment.trim()) throw new ApiError('VALIDATION', 'Заполните поле «Лечение».');
    const plan = a.servicesPaidAt ? planOfVisit(a) : billServices(a, services);
    settleServices(a);
    const p = patientById(a.patientId);

    const i = db.encounters.findIndex((e) => e.appointmentId === appointmentId);
    const saved = { ...clone(encounter), versions: encounter.versions + 1 };
    if (i >= 0) db.encounters[i] = saved;
    else db.encounters.push(saved);

    plan.version += 1;
    // ЗФ-05: формула правится в плане; в приём уходит снимок текущей формулы (для медкарты 043/у).
    if (!db.charts.some((c) => c.appointmentId === appointmentId)) {
      const last = db.charts.filter((c) => c.patientId === p.id).sort((x, y) => y.takenAt.localeCompare(x.takenAt))[0];
      db.charts.push({ id: nextId('ch'), patientId: p.id, appointmentId, planId: plan.id, takenAt: fx.DEMO_NOW, teeth: clone(last?.teeth ?? {}) });
    }
    if (encounter.recallWeeks) {
      const due = addMinutes(fx.DEMO_NOW, encounter.recallWeeks * 7 * 24 * 60);
      db.recalls.push({ id: nextId('rc'), patientId: p.id, patientName: initials(p), reason: `Врач назначил повторный визит через ${encounter.recallWeeks} нед.`, dueDate: clinicParts(due).date, patientPhone: p.phone, attempts: [] });
    }
    a.status = 'completed';
    a.closedAt = fx.DEMO_NOW;
    a.version += 1;
    // Жалобы, привязанные к визиту, закрываются вместе с приёмом в одной транзакции.
    for (const c of p.complaints.filter((x) => x.status === 'active' && x.appointmentId === a.id)) {
      c.status = 'resolved';
      c.resolvedAt = fx.DEMO_NOW;
      c.resolveReason = `Закрыта приёмом ${formatDate(a.start)}`;
    }
    return delay(undefined);
  },

  async plan(id) {
    require('plan.view');
    const plan = db.plans.find((p) => p.id === id);
    if (!plan) throw new ApiError('NOT_FOUND', 'План не найден.');
    const withPaid = clone(plan);
    for (const item of withPaid.items) {
      const rendered = db.rendered.filter((r) => r.planItemId === item.id);
      item.paidKop = rendered.reduce((s, r) => s + r.paidKop, 0);
      item.discountKop = rendered.reduce((s, r) => s + (r.discountKop ?? 0), 0) || undefined;
    }
    return delay(withPaid);
  },

  async plansOf(patientId) {
    require('plan.view');
    return delay(clone(db.plans.filter((p) => p.patientId === patientId)));
  },

  async addPlanItem(planId, stage, serviceId, tooth, appointmentId) {
    require('plan.edit');
    const plan = db.plans.find((p) => p.id === planId);
    if (!plan) throw new ApiError('NOT_FOUND', 'План не найден.');
    const s = fx.services.find((x) => x.id === serviceId && !x.archived);
    if (!s) throw new ApiError('VALIDATION', 'Услуги нет в действующем прейскуранте. Выберите другую.');
    if (!ACTIVE_PLAN.includes(plan.status)) throw new ApiError('PLAN_CLOSED', 'План закрыт для изменений.');
    const st = stage || plan.stages[0] || FIRST_STAGE;
    if (!plan.stages.includes(st)) plan.stages.push(st);
    plan.items.push({
      id: nextId('pi'),
      stage: st,
      tooth,
      serviceId,
      name: s.name,
      includes: s.includes && [...s.includes],
      idsKind: s.idsKind,
      consultation: Boolean(s.consultation),
      priceKop: s.priceKop,
      state: 'planned',
      paidKop: 0,
      addedOnVisit: appointmentId ? { appointmentId, at: fx.DEMO_NOW } : undefined,
      // ПЛН-03/06: новая позиция по текущей цене. В подписанном плане она ждёт подписи изменения,
      // остальные позиции остаются согласованными, и лечение по ним не останавливается.
      pendingSince: plan.agreedAt ? fx.DEMO_NOW : undefined,
    });
    plan.version += 1;
    return delay(undefined);
  },

  async addPlanStage(planId, title) {
    require('plan.edit');
    const plan = db.plans.find((p) => p.id === planId);
    if (!plan) throw new ApiError('NOT_FOUND', 'План не найден.');
    const t = title.trim();
    if (!t) throw new ApiError('VALIDATION', 'Назовите этап.');
    if (!plan.stages.includes(t)) plan.stages.push(t);
    plan.version += 1;
    return delay(undefined);
  },

  async removePlanItem(planId, itemId) {
    require('plan.edit');
    const plan = planToEdit(planId);
    const item = plan.items.find((i) => i.id === itemId);
    if (!item) throw new ApiError('NOT_FOUND', 'Этой услуги в плане уже нет.');
    if (!canRemoveItem(plan, item)) throw new ApiError('INVALID_STATUS', 'Пациент уже подписал эту услугу: убрать её нельзя.');
    plan.items = plan.items.filter((i) => i !== item);
    plan.version += 1;
    audit('plan.item_removed', `план № ${plan.number}: ${item.name}`);
    return delay(undefined);
  },

  async planTemplates() {
    require('plan.edit');
    return delay(clone(db.planTemplates.filter((t) => t.ownerId === ownerId()).map(({ ownerId: _o, ...t }) => t)));
  },

  async savePlanTemplate(title, planId) {
    require('plan.edit');
    const plan = db.plans.find((p) => p.id === planId);
    if (!plan) throw new ApiError('NOT_FOUND', 'План не найден.');
    if (plan.items.length === 0) throw new ApiError('VALIDATION', 'В плане нет услуг: сохранять нечего.');
    // Одна услуга на трёх зубах — одна строка шаблона: зубы выбирают заново для каждого пациента.
    const items = new Map(plan.items.map((i) => [`${i.stage}|${i.serviceId}`, { stage: i.stage, serviceId: i.serviceId, name: i.name, perTooth: false }]));
    for (const i of plan.items) if (i.tooth) items.get(`${i.stage}|${i.serviceId}`)!.perTooth = true;
    db.planTemplates.push({ id: nextId('pt'), ownerId: ownerId(), title: templateTitle(title, db.planTemplates), items: [...items.values()] });
    return delay(undefined);
  },

  async deletePlanTemplate(id) {
    require('plan.edit');
    db.planTemplates = db.planTemplates.filter((t) => t.id !== id || t.ownerId !== ownerId());
    return delay(undefined);
  },

  async applyPlanTemplate(planId, templateId, teeth, appointmentId) {
    require('plan.edit');
    const plan = planToEdit(planId);
    const template = db.planTemplates.find((t) => t.id === templateId && t.ownerId === ownerId());
    if (!template) throw new ApiError('NOT_FOUND', 'Шаблон не найден.');
    if (template.items.some((i) => i.perTooth) && teeth.length === 0) throw new ApiError('VALIDATION', 'Выберите зубы на формуле: в шаблоне есть услуги на зуб.');
    const known = (id: string) => fx.services.some((x) => x.id === id && !x.archived);
    const skipped = template.items.filter((i) => !known(i.serviceId)).map((i) => i.name);
    // План ещё без своих этапов: берём этапы шаблона, а то, что уже внесено, остаётся в первом из них.
    const stages = [...new Set(template.items.map((i) => i.stage))];
    if (stagesHidden(plan) && !plan.agreedAt && stages.length > 1) {
      plan.stages = [stages[0]];
      for (const i of plan.items) i.stage = stages[0];
    }
    let added = 0;
    for (const i of template.items.filter((x) => known(x.serviceId))) {
      for (const tooth of i.perTooth ? teeth.map(String) : ['']) {
        await mockApi.addPlanItem(planId, stagesHidden(plan) ? plan.stages[0] : i.stage, i.serviceId, tooth, appointmentId);
        added += 1;
      }
    }
    return { added, skipped };
  },

  async transferPlan(planId, doctorId, reason) {
    require('plan.transfer');
    const plan = planToEdit(planId);
    const why = reason.trim();
    if (why.length < 3) throw new ApiError('VALIDATION', 'Укажите причину передачи.');
    const doctor = staff.doctors().find((e) => e.id === doctorId);
    if (!doctor) throw new ApiError('NOT_FOUND', 'Врач не найден.');
    if (doctor.dismissed) throw new ApiError('VALIDATION', 'Этот врач больше не работает. Выберите другого.');
    if (doctorId === plan.doctorId) throw new ApiError('VALIDATION', 'План уже ведёт этот врач.');
    if (db.appointments.some((a) => a.planId === planId && a.status === 'in_chair')) throw new ApiError('INVALID_STATUS', 'По плану идёт или отложен приём. Сначала закройте его.');
    const from = employeeName(plan.doctorId);
    plan.doctorId = doctorId;
    audit('plan.transferred', `план № ${plan.number}: ${from} → ${doctor.shortName}, причина: ${why}`);
    return delay(undefined);
  },

  async sendPlan(planId, version, email) {
    require('plan.view');
    const plan = db.plans.find((p) => p.id === planId);
    if (!plan) throw new ApiError('NOT_FOUND', 'План не найден.');
    if (plan.items.length === 0) throw new ApiError('VALIDATION', 'В плане нет услуг: отправлять нечего.');
    if (plan.version !== version) throw new ApiError('VERSION_CONFLICT', 'План изменился после того, как вы его открыли. Проверьте состав и отправьте ещё раз.');
    const p = patientById(plan.patientId);
    if (!isSigned(p, 'pd_consent')) throw new ApiError('NO_CONSENT', 'Нет согласия на обработку персональных данных. Сначала оформите документы пациента.');
    if (!p.email) {
      if (!email || emailError(email)) throw new ApiError('VALIDATION', 'Укажите почту пациента.');
      p.email = email.trim();
    }
    // В журнал пишем факт, а не адрес.
    audit('plan.sent', `план № ${plan.number}, редакция ${plan.version}: смета отправлена пациенту на почту по его просьбе`);
    return delay(undefined);
  },

  async diaryTemplates() {
    require('encounter.edit');
    return delay(clone(db.diaryTemplates.filter((t) => t.ownerId === ownerId()).map(({ ownerId: _o, ...t }) => t)));
  },

  async saveDiaryTemplate(title, texts) {
    require('encounter.edit');
    const filled = Object.fromEntries(Object.entries(texts).filter(([, v]) => v?.trim()));
    if (Object.keys(filled).length === 0) throw new ApiError('VALIDATION', 'Дневник пустой: сохранять нечего.');
    db.diaryTemplates.push({ id: nextId('dt'), ownerId: ownerId(), title: templateTitle(title, db.diaryTemplates), texts: filled });
    return delay(undefined);
  },

  async deleteDiaryTemplate(id) {
    require('encounter.edit');
    db.diaryTemplates = db.diaryTemplates.filter((t) => t.id !== id || t.ownerId !== ownerId());
    return delay(undefined);
  },

  async postponeVisit(appointmentId) {
    require('encounter.edit');
    const a = apptById(appointmentId);
    requireOwnVisit(a);
    if (a.status !== 'in_chair') throw new ApiError('INVALID_STATUS', 'Отложить можно только начатый приём.');
    if (a.servicesPaidAt) throw new ApiError('SERVICES_PAID', 'Услуги приёма уже оплачены: закройте приём, а не откладывайте.');
    a.postponedAt ??= fx.DEMO_NOW;
    audit('visit.postponed', a.id);
    return delay(undefined);
  },

  async resumeVisit(appointmentId) {
    require('encounter.edit');
    const a = apptById(appointmentId);
    requireOwnVisit(a);
    if (a.status !== 'in_chair') throw new ApiError('INVALID_STATUS', 'Этот приём уже закрыт.');
    a.postponedAt = undefined;
    audit('visit.resumed', a.id);
    return delay(undefined);
  },

  async signedEstimate(planId, revision) {
    require('plan.view');
    const found = db.signed.find((x) => x.planId === planId && x.estimate.revision === revision);
    if (!found) throw new ApiError('NOT_FOUND', 'Подписанная смета не найдена.');
    return delay(clone(found.estimate));
  },

  async agreePlan(planId, version) {
    require('plan.edit');
    const plan = db.plans.find((p) => p.id === planId);
    if (!plan) throw new ApiError('NOT_FOUND', 'План не найден.');
    if (!ACTIVE_PLAN.includes(plan.status)) throw new ApiError('PLAN_CLOSED', 'План закрыт для изменений.');
    if (!hasUnsigned(plan)) throw new ApiError('INVALID_STATUS', 'Всё в плане уже подписано пациентом.');
    if (plan.items.length === 0) throw new ApiError('VALIDATION', 'В плане нет услуг: добавьте хотя бы одну.');
    if (plan.version !== version) throw new ApiError('VERSION_CONFLICT', 'План изменился после того, как вы его открыли. Проверьте состав, распечатайте смету заново и получите подпись.');
    // Подпись сметы целиком (первый раз) или подпись изменения (новые позиции).
    plan.agreedAt ??= fx.DEMO_NOW;
    for (const i of plan.items) delete i.pendingSince;
    plan.status = plan.items.some((i) => i.state === 'done') ? 'in_progress' : 'agreed';
    plan.version += 1;
    storeSigned(plan, fx.DEMO_NOW, viewer.name);
    audit('plan.agreed', `план № ${plan.number}`);
    return delay(undefined);
  },

  async declineTreatment(appointmentId) {
    require('encounter.edit');
    const a = apptById(appointmentId);
    requireOwnVisit(a);
    if (a.status !== 'in_chair') throw new ApiError('INVALID_STATUS', 'Отметить отказ от лечения можно только в идущем приёме.');
    // Версию записи не трогаем: это отметка приёма, а не изменение записи, и несохранённый дневник не должен сбрасываться.
    a.treatmentDeclinedAt ??= fx.DEMO_NOW;
    audit('visit.treatment_declined', `${a.id}: пациент отказался от лечения, в приёме только консультация`);
    return delay(undefined);
  },

  async chartsOf(patientId) {
    require('patient.medical.view');
    return delay(clone(db.charts.filter((c) => c.patientId === patientId).sort((x, y) => y.takenAt.localeCompare(x.takenAt))));
  },

  async saveChart({ patientId, planId, appointmentId, teeth }) {
    require('plan.edit');
    const plan = db.plans.find((x) => x.id === planId);
    if (!plan || plan.patientId !== patientId) throw new ApiError('NOT_FOUND', 'План не найден у этого пациента.');
    if (appointmentId) {
      const a = apptById(appointmentId);
      requireOwnVisit(a);
      if (a.status !== 'in_chair' || a.planId !== planId) throw new ApiError('INVALID_STATUS', 'Формулу к приёму можно сохранить только в идущем приёме по этому плану.');
    }
    // Снимок этого приёма (или этого плана вне приёма) перезаписывается, прежние снимки не меняются.
    const own = db.charts.find((c) => (appointmentId ? c.appointmentId === appointmentId : !c.appointmentId && c.planId === planId && clinicParts(c.takenAt).date === fx.DEMO_TODAY));
    if (own) {
      own.teeth = clone(teeth);
      own.takenAt = fx.DEMO_NOW;
    } else {
      db.charts.push({ id: nextId('ch'), patientId, planId, appointmentId, takenAt: fx.DEMO_NOW, teeth: clone(teeth) });
    }
    return delay(undefined);
  },

  async recalls() {
    require('appointment.manage');
    // БА-4: задача «позвонить» появляется, когда срок повторного визита наступил, а пациент не записан.
    return delay(
      clone(
        db.recalls.map((r) => ({ ...r, patientPhone: patientById(r.patientId).phone, noCalls: patientById(r.patientId).markers.includes('no_calls') || undefined })).filter(
          (r) => r.attempts.at(-1)?.outcome !== 'declined' && r.dueDate <= fx.DEMO_TODAY && !db.appointments.some((a) => a.patientId === r.patientId && holdsSlot(a) && a.status !== 'completed' && a.start > fx.DEMO_NOW),
        ),
      ),
    );
  },

  async logRecall(id, outcome, nextDate, note) {
    require('appointment.manage');
    const r = db.recalls.find((x) => x.id === id);
    if (!r) throw new ApiError('NOT_FOUND', 'Задача на звонок не найдена.');
    if (outcome === 'call_later' && (!nextDate || nextDate <= fx.DEMO_TODAY)) throw new ApiError('VALIDATION', 'Укажите будущую дату звонка.');
    if (outcome === 'declined' && !note?.trim()) throw new ApiError('VALIDATION', 'Укажите причину отказа.');
    r.attempts.push({ at: fx.DEMO_NOW, by: viewer.name, outcome, note: note?.trim() || undefined });
    if (outcome === 'call_later') r.dueDate = nextDate!;
    audit('recall.logged', `задача ${id}: ${outcome}`);
    return delay(undefined);
  },

  async reminderSettings() {
    require('settings.notifications');
    return delay(clone(db.reminderSettings));
  },

  async saveReminderSettings(s) {
    require('settings.notifications');
    const error = settingsError(s);
    if (error) throw new ApiError('VALIDATION', error);
    db.reminderSettings = clone(s);
    return delay(undefined);
  },

  async notificationLog() {
    require('settings.notifications');
    return delay(clone(db.log));
  },
};

function docName(kind: string): string {
  const map: Record<string, string> = {
    contract: 'Договор на платные услуги',
    pd_consent: 'Согласие на обработку ПДн',
    reminders_consent: 'Согласие на напоминания',
    health_form: 'Анкета здоровья',
  };
  return map[kind] ?? kind;
}

