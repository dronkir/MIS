/**
 * Контракт данных веб-клиента. Каждая функция соответствует эндпоинту из раздела 4.2
 * архитектуры (указан в комментарии). Сейчас его реализует `mock/mockApi.ts`;
 * когда бэкенд отдаст эндпоинт, реализация переключается на `@minimis/api-client`
 * без изменений в страницах.
 */
import type { PaymentState } from '../domain/appointment';
import type { Tender } from '../domain/fiscal';
import type {
  Appointment,
  AppointmentStatus,
  ClinicStatus,
  DentalChart,
  Diagnosis,
  DiscountPreset,
  DocumentKind,
  Employee,
  Encounter,
  Iso,
  Kop,
  NotificationLogEntry,
  Patient,
  RecallTask,
  Receipt,
  ReminderSettings,
  RenderedService,
  Room,
  RoomBlock,
  Service,
  Shift,
  TimelineEvent,
  ToothStatus,
  TreatmentPlan,
} from '../domain/types';

/** Ошибка API в духе RFC 9457: машинный код + понятное сообщение. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface Directory {
  rooms: Room[];
  employees: Employee[];
  services: Service[];
  discountPresets: DiscountPreset[];
  icd10: Diagnosis[];
  diarySnippets: { title: string; field: 'complaints' | 'objective' | 'treatment' | 'recommendations'; text: string }[];
  clinicAddress: string;
}

export interface AppointmentView extends Appointment {
  patientShortName: string;
  patientFullName: string;
  patientPhone: string;
  patientBirthDate: string;
  hasMedicalAlert: boolean;
  payment: PaymentState;
  /** Сколько осталось оплатить за этот визит. */
  dueKop: Kop;
  /** Документы для «Начать приём» на месте (без учёта ИДС, его закрывает врач). */
  adminDocsReady: boolean;
  /** Не хватает ИДС на вид вмешательства визита. */
  missingIds: string[];
}

export interface DayGrid {
  date: string;
  appointments: AppointmentView[];
  shifts: Shift[];
  blocks: RoomBlock[];
}

export interface PlanBrief {
  id: string;
  number: number;
  status: TreatmentPlan['status'];
  doneCount: number;
  itemCount: number;
  totalKop: Kop;
  paidKop: Kop;
}

export interface PatientSummary {
  patient: Patient;
  hasMedicalAlert: boolean;
  debtKop: Kop;
  advanceKop: Kop;
  activePlan?: PlanBrief;
  upcoming: AppointmentView[];
}

export interface PatientListItem {
  id: string;
  fullName: string;
  phone: string;
  birthDate: string;
  debtKop: Kop;
  advanceKop: Kop;
  cardNo: string;
}

export interface NewPatientInput {
  lastName: string;
  firstName: string;
  middleName: string;
  phone: string;
  birthDate: string;
  force?: boolean;
}

export interface NewAppointmentInput {
  patientId: string;
  roomId: string;
  start: Iso;
  durationMin: number;
  serviceIds: string[];
  title: string;
  source: string;
}

export const CANCEL_REASONS = ['Просьба пациента', 'Болезнь пациента', 'Болезнь врача', 'Ошибка записи', 'Другое'];

export const RESCHEDULE_REASONS = ['Просьба пациента', 'Болезнь врача', 'Изменение графика клиники', 'Ошибка записи', 'Другое'];

export interface ToPayItem {
  appointmentId: string;
  patientId: string;
  patientName: string;
  doctorName: string;
  roomName: string;
  closedAt: Iso;
  visitDueKop: Kop;
  debtKop: Kop;
}

export interface PaymentLine {
  renderedServiceId: string;
  name: string;
  tooth?: string;
  sourceNote: string;
  dueKop: Kop;
  today: boolean;
}

export interface PaymentContext {
  appointment: AppointmentView;
  doctorName: string;
  lines: PaymentLine[];
  advanceKop: Kop;
  patientEmail?: string;
}

export interface PayInput {
  appointmentId: string;
  discountPercent: number;
  tenders: Tender[];
  idempotencyKey: string;
  /** БА-5: электронный чек — только на адрес, который дал пациент. */
  eReceiptTo?: string;
}

export interface EncounterView {
  appointment: AppointmentView;
  encounter: Encounter;
  services: RenderedService[];
  charts: DentalChart[];
  medicalAlerts: string[];
  activePlan?: TreatmentPlan;
}

export interface CloseEncounterInput {
  appointmentId: string;
  encounter: Encounter;
  services: Omit<RenderedService, 'id' | 'paidKop' | 'renderedAt' | 'patientId' | 'appointmentId'>[];
  teeth: Partial<Record<number, ToothStatus>>;
}

export interface MiniMisApi {
  directory(): Promise<Directory>; // GET /directories/*
  clinicStatus(): Promise<ClinicStatus>; // GET /cash-shifts/current + статус шлюза
  day(date: string): Promise<DayGrid>; // GET /schedule/grid?date=
  appointment(id: string): Promise<AppointmentView>; // GET /appointments/{id}
  setStatus(id: string, to: AppointmentStatus, version: number, reason?: string): Promise<void>; // POST /appointments/{id}/status
  resolveCancelRequest(id: string, accept: boolean): Promise<void>; // POST /appointments/{id}/cancel
  createAppointment(input: NewAppointmentInput): Promise<Appointment>; // POST /appointments
  reschedule(id: string, roomId: string, start: Iso, durationMin: number, version: number, reason: string): Promise<void>; // PATCH /appointments/{id}

  searchPatients(q: string): Promise<PatientListItem[]>; // GET /patients?q=
  patientSummary(id: string): Promise<PatientSummary>; // GET /patients/{id}
  timeline(id: string): Promise<TimelineEvent[]>; // GET /patients/{id}/timeline
  createPatient(input: NewPatientInput): Promise<Patient>; // POST /patients
  updatePatient(id: string, patch: Partial<Patient>): Promise<void>; // PATCH /patients/{id}
  markDocument(patientId: string, kind: DocumentKind, action: 'sign' | 'scan' | 'handover'): Promise<void>; // POST /patients/{id}/documents

  doctorDay(doctorId: string, date: string): Promise<AppointmentView[]>; // GET /schedule/grid?doctorId=
  startVisit(appointmentId: string, emergencyReason?: string): Promise<void>; // POST /appointments/{id}/status in_chair
  encounter(appointmentId: string): Promise<EncounterView>; // GET /encounters/{id}
  saveDraft(appointmentId: string, encounter: Encounter): Promise<Iso>; // PUT /encounters/{id}
  closeEncounter(input: CloseEncounterInput): Promise<void>; // POST /encounters/{id}/close

  plan(id: string): Promise<TreatmentPlan>; // GET /plans/{id}
  plansOf(patientId: string): Promise<TreatmentPlan[]>; // GET /plans?patientId=
  addPlanItem(planId: string, stage: string, serviceId: string, tooth: string): Promise<void>; // PATCH /plans/{id}

  toPay(): Promise<ToPayItem[]>; // GET /appointments?status=completed&unpaid=true
  paymentContext(appointmentId: string): Promise<PaymentContext>;
  pay(input: PayInput): Promise<Receipt[]>; // POST /payments (Idempotency-Key)
  creditVisit(appointmentId: string): Promise<Receipt>; // POST /payments {kind: credit}
  requestDiscount(appointmentId: string, percent: number, reason: string): Promise<{ requestId: string }>; // POST /discounts
  receiptsOf(patientId: string): Promise<Receipt[]>;

  recalls(): Promise<RecallTask[]>; // GET /recalls
  reminderSettings(): Promise<ReminderSettings>;
  saveReminderSettings(s: ReminderSettings): Promise<void>;
  notificationLog(): Promise<NotificationLogEntry[]>; // GET /notifications
}
