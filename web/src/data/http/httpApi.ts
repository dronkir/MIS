import type { components, paths } from '@minimis/api-client';
import type { BoardNow } from '../../domain/board';
import { maskPhone } from '../../domain/masks';
import { addMinutes } from '../../domain/time';
import type { Encounter, Patient, ToothStatus } from '../../domain/types';
import { ApiError, type AppointmentView, type AuthApi, type BackofficeApi, type BillingApi, type DayGrid, type DevicesApi, type Me, type MiniMisApi, type PricelistApi, type RosterApi, type RosterView, type StaffApi } from '../contract';
import { call, http } from './client';

type MeDto = paths['/api/v1/auth/me']['get']['responses']['200']['content']['application/json'];
/** Права на контакты пациента на сервере пока нет, поэтому решает роль: врач без других ролей их не видит. */
const toMe = ({ doctorId, ...me }: MeDto): Me => ({
  ...me,
  doctorId: doctorId ?? undefined,
});
const loadMe = async () => toMe(await call(http.GET('/api/v1/auth/me')));

const auth: AuthApi = {
  me: () =>
    loadMe().catch((e: unknown) => {
      if (e instanceof ApiError && e.code === 'UNAUTHENTICATED') return null;
      throw e;
    }),
  async login(login, password) {
    await call(http.POST('/api/v1/auth/login', { body: { login, password } }));
    return loadMe();
  },
  logout: () => call(http.POST('/api/v1/auth/logout')),
  changePassword: (currentPassword, newPassword) => call(http.POST('/api/v1/auth/password', { body: { currentPassword, newPassword } })),
};

const byId = (id: string) => ({ params: { path: { id } } });
const staff: StaffApi = {
  async staff() {
    const [employees, users, events] = await Promise.all([call(http.GET('/api/v1/employees')), call(http.GET('/api/v1/users')), call(http.GET('/api/v1/employees/events'))]);
    return { employees: employees.map((e) => ({ ...e, phone: maskPhone(e.phone) })), users, events };
  },
  createEmployee: async (input, access) => (await call(http.POST('/api/v1/employees', { body: { ...input, access } }))).issued,
  updateEmployee: (id, input) => call(http.PATCH('/api/v1/employees/{id}', { ...byId(id), body: input })),
  dismissEmployee: (id, reason) => call(http.POST('/api/v1/employees/{id}/dismiss', { ...byId(id), body: { reason } })),
  rehireEmployee: (id) => call(http.POST('/api/v1/employees/{id}/rehire', byId(id))),
  createUser: (employeeId, access) => call(http.POST('/api/v1/users', { body: { employeeId, ...access } })),
  updateUser: (id, access) => call(http.PATCH('/api/v1/users/{id}', { ...byId(id), body: access })),
  resetPassword: (id) => call(http.POST('/api/v1/users/{id}/reset-password', byId(id))),
  setUserBlocked: (id, blocked, reason) =>
    blocked ? call(http.POST('/api/v1/users/{id}/block', { ...byId(id), body: { reason: reason ?? '' } })) : call(http.POST('/api/v1/users/{id}/unblock', byId(id))),
};

const devices: DevicesApi = {
  devices: () => call(http.GET('/api/v1/devices')),
  createDevice: (kind, name) => call(http.POST('/api/v1/devices', { body: { kind, name } })),
  newDeviceCode: (id) => call(http.POST('/api/v1/devices/{id}/code', byId(id))),
  revokeDevice: (id) => call(http.DELETE('/api/v1/devices/{id}', byId(id))),
  thisDevice: () =>
    call(http.GET('/api/v1/device')).catch((e: unknown) => {
      if (e instanceof ApiError && e.code === 'DEVICE_NOT_CONNECTED') return null;
      throw e;
    }),
  connectDevice: (code) => call(http.POST('/api/v1/device/connect', { body: { code } })),
};

type PatientDto = components['schemas']['PatientDto'];
const toPatient = (p: PatientDto): Patient => ({ ...p, phone: maskPhone(p.phone) });

/** Сервер отдаёт время в UTC, экраны сравнивают строки во времени клиники: приводим к одному виду. */
const clinicTime = (iso: string) => addMinutes(iso, 0);
const slotTime = <T extends { start: string }>(x: T): T => ({ ...x, start: clinicTime(x.start) });
const spanTime = <T extends { start: string; end: string }>(x: T): T => ({ ...x, start: clinicTime(x.start), end: clinicTime(x.end) });
const toVisit = (a: components['schemas']['AppointmentViewDto']): AppointmentView => ({
  ...spanTime(a),
  patientPhone: maskPhone(a.patientPhone),
  reschedules: a.reschedules?.map((r) => ({ ...r, fromStart: clinicTime(r.fromStart), toStart: clinicTime(r.toStart) })),
});
const visitsOf = async (patientId: string) => (await call(http.GET('/api/v1/patients/{id}/appointments', byId(patientId)))).map(toVisit);
const range = async (from: string, to: string): Promise<DayGrid[]> =>
  (await call(http.GET('/api/v1/schedule/grid', { params: { query: { from, to } } }))).map((d) => ({
    date: d.date,
    appointments: d.appointments.map(toVisit),
    shifts: d.shifts.map(spanTime),
    blocks: d.blocks.map(spanTime),
  }));

type WaitlistItemDto = components['schemas']['WaitlistItemDto'];
const toWaiting = (w: WaitlistItemDto) => ({ ...w, patientPhone: maskPhone(w.patientPhone), cancelledVisit: w.cancelledVisit && slotTime(w.cancelledVisit), closed: w.closed && { ...w.closed, visit: w.closed.visit && slotTime(w.closed.visit) } });

type BoardNowDto = components['schemas']['BoardNowDto'];
const toBoardNow = ({ kind, start, seq, at }: BoardNowDto): BoardNow => {
  if (kind === 'invite') return { kind, start: clinicTime(start!), seq: seq! };
  if (kind === 'opens') return { kind, at: clinicTime(at!) };
  return { kind };
};

const schedule = {
  board: async () => ({
    rooms: (await call(http.GET('/api/v1/board'))).rooms.map((r) => ({
      ...r,
      now: toBoardNow(r.now),
      next: r.next.map((v) => ({ ...slotTime(v), delayedTo: v.delayedTo && clinicTime(v.delayedTo) })),
    })),
  }),
  invite: (id, version) => call(http.POST('/api/v1/appointments/{id}/invite', { ...byId(id), body: { version } })),
  cancelInvite: (id, version) => call(http.DELETE('/api/v1/appointments/{id}/invite', { params: { path: { id }, query: { version } } })),
  range,
  day: async (date) => (await range(date, date))[0],
  load: (from, to, filter) => call(http.GET('/api/v1/schedule/load', { params: { query: { from, to, ...filter } } })),
  freeDays: async (query) => (await call(http.GET('/api/v1/schedule/free', { params: { query } }))).map((d) => ({ ...d, slots: d.slots.map(slotTime) })),
  doctorDay: async (doctorId, date) => (await call(http.GET('/api/v1/schedule/doctors/{doctorId}', { params: { path: { doctorId }, query: { date } } }))).map(toVisit),
  cancelRequests: async () => (await call(http.GET('/api/v1/appointments/cancel-requests'))).map(toVisit),
  appointment: async (id) => toVisit(await call(http.GET('/api/v1/appointments/{id}', byId(id)))),
  createAppointment: async (input) => toVisit(await call(http.POST('/api/v1/appointments', { body: input }))),
  reschedule: (id, roomId, start, durationMin, version, reason) =>
    call(http.PATCH('/api/v1/appointments/{id}', { ...byId(id), body: { roomId, start, durationMin, version, reason } })),
  setStatus: (id, to, version, reason, waitlist) => call(http.POST('/api/v1/appointments/{id}/status', { ...byId(id), body: { to, version, reason, waitlist } })),
  resolveCancelRequest: (id, accept) => call(http.POST('/api/v1/appointments/{id}/cancel-request', { ...byId(id), body: { accept } })),
  acknowledgeScript: (id, version) => call(http.POST('/api/v1/appointments/{id}/script-ack', { ...byId(id), body: { version } })),
  visitsOf,
  waitlist: async (query) => (await call(http.GET('/api/v1/waitlist', { params: { query } }))).map(toWaiting),
  addToWaitlist: async (input) => toWaiting(await call(http.POST('/api/v1/waitlist', { body: input }))),
  moveWaitlistDate: (id, date) => call(http.POST('/api/v1/waitlist/{id}/date', { ...byId(id), body: { date } })),
  removeFromWaitlist: (id, reason, comment) => call(http.POST('/api/v1/waitlist/{id}/remove', { ...byId(id), body: { reason, comment } })),
} satisfies Partial<MiniMisApi>;

const patients = {
  searchPatients: async (q) => (await call(http.GET('/api/v1/patients', { params: { query: { q } } }))).map((p) => ({ ...p, phone: maskPhone(p.phone) })),
  async patientSummary(id) {
    const [s, visits, activePlans] = await Promise.all([call(http.GET('/api/v1/patients/{id}', byId(id))), visitsOf(id), call(http.GET('/api/v1/patients/{id}/active-plans', byId(id)))]);
    const upcoming = visits.filter((a) => new Date(a.start) >= new Date() && !['cancelled', 'no_show', 'completed'].includes(a.status)).reverse();
    return { ...s, patient: toPatient(s.patient), activePlans, upcoming };
  },
  timeline: (id) => call(http.GET('/api/v1/patients/{id}/timeline', byId(id))),
  createPatient: async (input) => toPatient(await call(http.POST('/api/v1/patients', { body: input }))),
  updatePatient: (id, { lastName, firstName, middleName, birthDate, sex, phone, email, address, passport, passportIssued, inn, representative }) =>
    call(http.PATCH('/api/v1/patients/{id}', { ...byId(id), body: { lastName, firstName, middleName, birthDate, sex, phone, email, address, passport, passportIssued, inn, representative } })),
  setMarkers: (id, markers) => call(http.PUT('/api/v1/patients/{id}/markers', { ...byId(id), body: { markers } })),
  addComplaint: (id, text) => call(http.POST('/api/v1/patients/{id}/complaints', { ...byId(id), body: { text } })),
  resolveComplaint: (id, complaintId, reason) => call(http.POST('/api/v1/patients/{id}/complaints/{complaintId}/resolve', { params: { path: { id, complaintId } }, body: { reason } })),
  async markDocument(id, kind, action) {
    if (kind === 'health_form') throw new ApiError('VALIDATION', 'Этот документ так не отмечается.');
    // Отдельного ИДС на осмотр на сервере пока нет: там осмотр закрывает бланк терапии.
    await call(http.POST('/api/v1/patients/{id}/documents', { ...byId(id), body: { kind: kind === 'ids_exam' ? 'ids_therapy' : kind, action } }));
  },
  saveHealthForm: (id, answers) => call(http.PUT('/api/v1/patients/{id}/health-form', { ...byId(id), body: { answers } })),
  confirmHealthForm: (id, version) => call(http.POST('/api/v1/patients/{id}/health-form/confirm', { ...byId(id), body: { version } })),
  addDoctorAlert: (id, text) => call(http.POST('/api/v1/patients/{id}/alerts', { ...byId(id), body: { text } })),
  removeDoctorAlert: (id, alertId, reason) => call(http.POST('/api/v1/patients/{id}/alerts/{alertId}/remove', { params: { path: { id, alertId } }, body: { reason } })),
  reviewSubmission: (id, submissionId, accept, note) =>
    call(http.POST('/api/v1/patients/{id}/submissions/{submissionId}/review', { params: { path: { id, submissionId } }, body: { accept, note } })),
} satisfies Partial<MiniMisApi>;

const ofMonth = (month: string) => ({ params: { path: { month } } });
const roster: RosterApi = {
  // Вид ячейки сервер описывает одним типом, а экран — объединением: состав полей один и тот же.
  roster: async (month) => (await call(http.GET('/api/v1/rosters/{month}', ofMonth(month)))) as RosterView,
  changeRoster: ({ month, ...body }) => call(http.POST('/api/v1/rosters/{month}/changes', { ...ofMonth(month), body })),
  approveRoster: (month, version) => call(http.POST('/api/v1/rosters/{month}/approve', { ...ofMonth(month), body: { version } })),
};

const pricelist: PricelistApi = {
  async pricelist() {
    const [services, categories, cancelReasons, leadSources, waitlistTaskTypes, waitlistRemoveReasons, icd10] = await Promise.all([
      call(http.GET('/api/v1/services')),
      call(http.GET('/api/v1/service-categories')),
      call(http.GET('/api/v1/directories/cancel-reasons')),
      call(http.GET('/api/v1/directories/lead-sources')),
      call(http.GET('/api/v1/directories/waitlist-task-types')),
      call(http.GET('/api/v1/directories/waitlist-remove-reasons')),
      call(http.GET('/api/v1/directories/icd10')),
    ]);
    return { services, categories, cancelReasons, leadSources, waitlistTaskTypes, waitlistRemoveReasons, icd10Count: icd10.length };
  },
  createService: (input) => call(http.POST('/api/v1/services', { body: input })),
  updateService: (id, version, input) => call(http.PATCH('/api/v1/services/{id}', { ...byId(id), body: { ...input, version } })),
  activateServices: (ids) => call(http.POST('/api/v1/services/activate', { body: { ids } })),
  archiveService: (id) => call(http.POST('/api/v1/services/{id}/archive', byId(id))),
  setServicePrice: (id, priceKop, from) => call(http.POST('/api/v1/services/{id}/prices', { ...byId(id), body: { priceKop, from } })),
  cancelServicePrice: (id, from) => call(http.DELETE('/api/v1/services/{id}/prices/{from}', { params: { path: { id, from } } })),
  saveServiceCategory: async ({ id, ...body }) => {
    if (id) await call(http.PATCH('/api/v1/service-categories/{id}', { ...byId(id), body }));
    else await call(http.POST('/api/v1/service-categories', { body }));
  },
  importPricelist: (body) => call(http.POST('/api/v1/services/import', { body })),
  addCancelReason: async (body) => void (await call(http.POST('/api/v1/directories/cancel-reasons', { body }))),
  setCancelReasonActive: (id, active) => call(http.PATCH('/api/v1/directories/cancel-reasons/{id}', { ...byId(id), body: { active } })),
  addLeadSource: async (name) => void (await call(http.POST('/api/v1/directories/lead-sources', { body: { name } }))),
  setLeadSourceActive: (id, active) => call(http.PATCH('/api/v1/directories/lead-sources/{id}', { ...byId(id), body: { active } })),
  addWaitlistTaskType: async (name) => void (await call(http.POST('/api/v1/directories/waitlist-task-types', { body: { name } }))),
  setWaitlistTaskTypeActive: (id, active) => call(http.PATCH('/api/v1/directories/waitlist-task-types/{id}', { ...byId(id), body: { active } })),
  addWaitlistRemoveReason: async (name) => void (await call(http.POST('/api/v1/directories/waitlist-remove-reasons', { body: { name } }))),
  setWaitlistRemoveReasonActive: (id, active) => call(http.PATCH('/api/v1/directories/waitlist-remove-reasons/{id}', { ...byId(id), body: { active } })),
  importIcd10: (rows) => call(http.POST('/api/v1/directories/icd10/import', { body: { rows } })),
};

const ofVisit = (appointmentId: string) => ({ params: { path: { appointmentId } } });
/** Серверу уходит то, что ввёл врач. Названия диагнозов, цены и состав он берёт у себя. */
const toDiary = ({ complaints, anamnesis, objective, treatment, recommendations, diagnoses, recallWeeks }: Encounter) => ({
  complaints,
  anamnesis,
  objective,
  treatment,
  recommendations,
  recallWeeks,
  diagnoses: diagnoses.map(({ code, tooth }) => ({ code, tooth: tooth || undefined })),
});

const treatment = {
  startVisit: (id, choice, emergencyReason) =>
    call(
      http.POST('/api/v1/appointments/{id}/start', {
        ...byId(id),
        body: { ...(choice.kind === 'plan' ? { planId: choice.planId } : { newPlan: { title: choice.title } }), emergencyReason },
      }),
    ),
  async encounter(id) {
    const v = await call(http.GET('/api/v1/encounters/{appointmentId}', ofVisit(id)));
    return { ...v, appointment: toVisit(v.appointment) };
  },
  saveDraft: async (id, encounter) => (await call(http.PUT('/api/v1/encounters/{appointmentId}', { ...ofVisit(id), body: toDiary(encounter) }))).savedAt,
  closeEncounter: ({ appointmentId, encounter, services }) =>
    call(
      http.POST('/api/v1/encounters/{appointmentId}/close', {
        ...ofVisit(appointmentId),
        body: { ...toDiary(encounter), services: services.map(({ serviceId, planItemId }) => ({ serviceId, planItemId })) },
      }),
    ),
  declineTreatment: (id) => call(http.POST('/api/v1/encounters/{appointmentId}/decline-treatment', ofVisit(id))),
  plan: (id) => call(http.GET('/api/v1/plans/{id}', byId(id))),
  plansOf: (patientId) => call(http.GET('/api/v1/plans', { params: { query: { patientId } } })),
  addPlanItem: (id, stage, serviceId, tooth, appointmentId) => call(http.POST('/api/v1/plans/{id}/items', { ...byId(id), body: { stage, serviceId, tooth, appointmentId } })),
  addPlanStage: (id, title) => call(http.POST('/api/v1/plans/{id}/stages', { ...byId(id), body: { title } })),
  agreePlan: (id, version) => call(http.POST('/api/v1/plans/{id}/agree', { ...byId(id), body: { version } })),
  transferPlan: (id, doctorId, reason) => call(http.POST('/api/v1/plans/{id}/transfer', { ...byId(id), body: { doctorId, reason } })),
  signedEstimate: (id, revision) => call(http.GET('/api/v1/plans/{id}/signed/{revision}', { params: { path: { id, revision } } })),
  chartsOf: (id) => call(http.GET('/api/v1/patients/{id}/dental-charts', byId(id))),
  saveChart: (body) => call(http.POST('/api/v1/dental-charts', { body: { ...body, teeth: body.teeth as Record<string, ToothStatus> } })),
} satisfies Partial<MiniMisApi>;

type ReceiptDto = components['schemas']['ReceiptDto'];
const toReceipts = (list: ReceiptDto[]) => list.map((r) => ({ ...r, createdAt: clinicTime(r.createdAt) }));
const keyed = (key: string) => ({ params: { header: { 'Idempotency-Key': key } } });

const billing: BillingApi = {
  async clinicStatus() {
    const s = await call(http.GET('/api/v1/cash-shifts/current'));
    return { ...s, cashShift: s.cashShift && { ...s.cashShift, openedAt: clinicTime(s.cashShift.openedAt) } };
  },
  toPay: async () => (await call(http.GET('/api/v1/payments/queue'))).map((q) => ({ ...q, closedAt: clinicTime(q.closedAt) })),
  async paymentContext(id) {
    const c = await call(http.GET('/api/v1/appointments/{id}/payment', byId(id)));
    return { ...c, appointment: toVisit(c.appointment) };
  },
  pay: async ({ idempotencyKey, ...body }) => toReceipts(await call(http.POST('/api/v1/payments', { ...keyed(idempotencyKey), body }))),
  payDebt: () => Promise.reject(new ApiError('NOT_CONNECTED', 'Погашение долга ещё не подключено к серверу.')),
  creditVisit: async (appointmentId) => toReceipts([await call(http.POST('/api/v1/payments/credit', { body: { appointmentId } }))])[0],
  payAdvance: async ({ idempotencyKey, ...body }) => toReceipts(await call(http.POST('/api/v1/payments/advance', { ...keyed(idempotencyKey), body }))),
  refundable: async (id) => (await call(http.GET('/api/v1/patients/{id}/refundable', byId(id)))).map((p) => ({ ...p, at: clinicTime(p.at) })),
  refund: async ({ idempotencyKey, ...body }) => toReceipts(await call(http.POST('/api/v1/refunds', { ...keyed(idempotencyKey), body }))),
  receiptsOf: async (id) => toReceipts(await call(http.GET('/api/v1/patients/{id}/receipts', byId(id)))),
  selectRegister: (roomId) => call(http.PUT('/api/v1/cash-shifts/register', { body: { roomId } })),
  openCashShift: () => call(http.POST('/api/v1/cash-shifts/open')),
  closeCashShift: (number) => call(http.POST('/api/v1/cash-shifts/close', { body: { number } })),
  cashShiftTotals: () => call(http.GET('/api/v1/cash-shifts/current/totals')),
  printXReport: () => call(http.POST('/api/v1/cash-shifts/x-report')),
  fiscalProblems: async () => (await call(http.GET('/api/v1/fiscal/receipts/problems'))).map((p) => ({ ...p, createdAt: clinicTime(p.createdAt) })),
  correctReceipt: (id) => call(http.POST('/api/v1/fiscal/receipts/{id}/correction', byId(id))),
  addDiscountPreset: (body) => call(http.POST('/api/v1/directories/discounts', { body })),
  setDiscountPresetActive: (id, active) => call(http.PATCH('/api/v1/directories/discounts/{id}', { ...byId(id), body: { active } })),
  requestDiscount: (appointmentId, percent, reason) => call(http.POST('/api/v1/discount-requests', { body: { appointmentId, percent, reason } })),
  discountRequests: async () => (await call(http.GET('/api/v1/discount-requests'))).map((d) => ({ ...d, requestedAt: clinicTime(d.requestedAt) })),
  decideDiscount: (id, approve) => call(http.POST('/api/v1/discount-requests/{id}/decision', { ...byId(id), body: { approve } })),
};

const created = <T extends { createdAt: string }>(x: T): T => ({ ...x, createdAt: clinicTime(x.createdAt) });

/**
 * Решения 30.12 (правка и отправка заказа, подсчёт по материалам без серий, цены и характеристики в поступлении)
 * пока проверяются в демо. На сервере этих методов ещё нет, и он требует серию у лекарств.
 */
const backoffice: Omit<BackofficeApi, 'updateOrder' | 'sendOrder' | 'saveSupplyPrices' | 'saveInventoryCounts' | 'createSupply'> = {
  finance: () => call(http.GET('/api/v1/finance')),
  createFinOperation: ({ idempotencyKey, ...body }) => call(http.POST('/api/v1/finance/operations', { ...keyed(idempotencyKey), body })),
  cancelFinOperation: (id, reason) => call(http.POST('/api/v1/finance/operations/{id}/cancel', { ...byId(id), body: { reason } })),
  offsetPrepayment: (supplyId) => call(http.POST('/api/v1/supplies/{id}/offset-prepayment', byId(supplyId))),
  closePeriod: (through) => call(http.POST('/api/v1/finance/periods/close', { body: { through } })),
  reopenPeriod: (reason) => call(http.POST('/api/v1/finance/periods/reopen', { body: { reason } })),
  async materials() {
    const v = await call(http.GET('/api/v1/materials'));
    const moment = <T extends { at: string }>(x: T | undefined) => x && { ...x, at: clinicTime(x.at) };
    return {
      ...v,
      orders: v.orders.map(created),
      inventories: v.inventories.map((i) => ({ ...created(i), applied: moment(i.applied), cancelled: moment(i.cancelled) })),
    };
  },
  addMaterial: ({ name, category, unit, packUnit, packSize, minQty, medicine }) => call(http.POST('/api/v1/materials', { body: { name, category, unit, packUnit, packSize, minQty, medicine } })),
  updateMaterial: (id, { name, category, minQty, medicine }) => call(http.PATCH('/api/v1/materials/{id}', { ...byId(id), body: { name, category, minQty, medicine } })),
  addWarehouse: (name) => call(http.POST('/api/v1/warehouses', { body: { name } })),
  createOrder: ({ idempotencyKey, supplier, comment, lines }) =>
    call(http.POST('/api/v1/material-orders', { ...keyed(idempotencyKey), body: { supplier, comment, lines: lines.map(({ materialId, packs }) => ({ materialId, packs })) } })),
  cancelOrder: (id, reason) => call(http.POST('/api/v1/material-orders/{id}/cancel', { ...byId(id), body: { reason } })),
  checkSupplyPrices: (id, prices) => call(http.POST('/api/v1/supplies/{id}/check-prices', { ...byId(id), body: { prices } })),
  cancelSupply: (id, reason) => call(http.POST('/api/v1/supplies/{id}/cancel', { ...byId(id), body: { reason } })),
  createStockMove: ({ idempotencyKey, ...body }) => call(http.POST('/api/v1/stock-moves', { ...keyed(idempotencyKey), body })),
  cancelStockMove: (id, reason) => call(http.POST('/api/v1/stock-moves/{id}/cancel', { ...byId(id), body: { reason } })),
  createInventory: ({ idempotencyKey, ...body }) => call(http.POST('/api/v1/inventories', { ...keyed(idempotencyKey), body })),
  addFoundBatch: (id, { idempotencyKey, ...body }) => call(http.POST('/api/v1/inventories/{id}/found', { params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey } }, body: { ...body, lot: '' } })),
  removeFoundBatch: (id, foundId) => call(http.DELETE('/api/v1/inventories/{id}/found/{foundId}', { params: { path: { id, foundId } } })),
  checkReceiptPrices: (id, prices) => call(http.POST('/api/v1/stock-receipts/{id}/check-prices', { ...byId(id), body: { prices } })),
  applyInventory: (id, shortageCause) => call(http.POST('/api/v1/inventories/{id}/apply', { ...byId(id), body: { shortageCause } })),
  cancelInventory: (id, reason) => call(http.POST('/api/v1/inventories/{id}/cancel', { ...byId(id), body: { reason } })),
};

const reminders = {
  recalls: async () =>
    (await call(http.GET('/api/v1/recalls'))).map((r) => ({ ...r, patientPhone: maskPhone(r.patientPhone), attempts: r.attempts.map((a) => ({ ...a, at: clinicTime(a.at) })) })),
  logRecall: (id, outcome, nextDate, note) => call(http.POST('/api/v1/recalls/{id}/attempts', { ...byId(id), body: { outcome, nextDate, note } })),
  stopReminders: (id) => call(http.POST('/api/v1/patients/{id}/reminders/stop', byId(id))),
  reminderSettings: () => call(http.GET('/api/v1/notifications/settings')),
  saveReminderSettings: ({ rules, quietFrom, quietTo }) =>
    call(http.PUT('/api/v1/notifications/settings', { body: { rules: rules.map(({ code, value, enabled, template }) => ({ code, value, enabled, template })), quietFrom, quietTo } })),
  notificationLog: async () => (await call(http.GET('/api/v1/notifications'))).map((n) => ({ ...n, at: clinicTime(n.at) })),
} satisfies Partial<MiniMisApi>;

/** Общий справочник экранов. Чего на сервере ещё нет, то пусто: каждый блок добавляет своё. */
const directory: MiniMisApi['directory'] = async () => {
  const [rooms, employees, services, icd10, cancelReasons, leadSources, markers, diarySnippets, booking, discountPresets, taskTypes, removeReasons] = await Promise.all([
    call(http.GET('/api/v1/directories/rooms')),
    call(http.GET('/api/v1/directories/doctors')),
    call(http.GET('/api/v1/directories/services')),
    call(http.GET('/api/v1/directories/icd10')),
    call(http.GET('/api/v1/directories/cancel-reasons')),
    call(http.GET('/api/v1/directories/lead-sources')),
    call(http.GET('/api/v1/directories/markers')),
    call(http.GET('/api/v1/directories/diary-snippets')),
    call(http.GET('/api/v1/directories/booking')),
    call(http.GET('/api/v1/directories/discounts')),
    call(http.GET('/api/v1/directories/waitlist-task-types')),
    call(http.GET('/api/v1/directories/waitlist-remove-reasons')),
  ]);
  const reasons = cancelReasons.filter((r) => r.active);
  return {
    rooms,
    employees,
    services,
    icd10,
    cancelReasons: reasons.filter((r) => r.forCancel).map((r) => r.name),
    rescheduleReasons: reasons.filter((r) => r.forReschedule).map((r) => r.name),
    leadSources: leadSources.filter((r) => r.active).map((r) => r.name),
    waitlistTaskTypes: taskTypes.filter((r) => r.active).map((r) => r.name),
    waitlistRemoveReasons: removeReasons.filter((r) => r.active).map((r) => r.name),
    markers,
    ...booking,
    diarySnippets,
    discountPresets,
  };
};

/** Блоки, у которых уже есть сервер. Новый блок добавляет сюда свои методы. */
const connected: Partial<MiniMisApi> = { ...auth, ...staff, ...devices, ...patients, ...schedule, ...roster, ...pricelist, ...treatment, ...billing, ...backoffice, ...reminders, directory };

/** Остальные методы честно отвечают, что сервера ещё нет: демо-данные рядом с настоящими недопустимы. */
export const httpApi = new Proxy(connected, {
  get: (target, name) => Reflect.get(target, name) ?? (() => Promise.reject(new ApiError('NOT_CONNECTED', 'Этот раздел ещё не подключён к серверу.'))),
}) as MiniMisApi;
