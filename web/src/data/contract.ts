/**
 * Контракт данных веб-клиента. Каждая функция соответствует эндпоинту из раздела 4.2
 * архитектуры (указан в комментарии). Сейчас его реализует `mock/mockApi.ts`;
 * когда бэкенд отдаст эндпоинт, реализация переключается на `@minimis/api-client`
 * без изменений в страницах.
 */
import type { Board } from '../domain/board';
import type { ConnectCode, DeviceKind, HallDevice, ThisDevice } from '../domain/device';
import type { FreeDay } from '../domain/schedule';
import type { PaymentState } from '../domain/appointment';
import type { HealthAnswers } from '../domain/healthForm';
import type { FinAccount, FinKind, FinOperation } from '../domain/finance';
import type { Direction, ImportResult, ImportRow, PricelistService, ServiceCategory, ServiceInput } from '../domain/pricelist';
import type { Icd10Row } from '../domain/pricelistFile';
import type { Report, ReportBreakdown, ReportName } from '../domain/reports';
import type { Tender } from '../domain/fiscal';
import type { Batch, Material, MaterialOrder, Inventory, StockMove, StockMoveKind, StockReceipt, Supply, Warehouse } from '../domain/materials';
import type { RosterCellInput, RosterCorrection, RosterPeriod, RosterRow } from '../domain/roster';
import type { AdjustmentKind, PayIssue, PayLine, PayScheme, PaySchemeVersion, PayStepKey, PayTarget } from '../domain/payroll';
import type { AccessInput, EmployeeInput, Position, StaffEvent, StaffMember, UserAccount } from '../domain/staff';
import type {
  BookingScript,
  Complaint,
  MarkerCode,
  MarkerDef,
  WaitlistEntry,
  Appointment,
  AppointmentStatus,
  ClinicStatus,
  DentalChart,
  Diagnosis,
  DiscountPreset,
  DocumentKind,
  Employee,
  DiaryTemplate,
  Encounter,
  Iso,
  Kop,
  NotificationLogEntry,
  DoctorAlert,
  Patient,
  PaymentMethod,
  PatientSubmission,
  SubmissionField,
  Permission,
  RecallOutcome,
  RecallTask,
  Receipt,
  ReminderSettings,
  RoleCode,
  RevenuePlanLine,
  RenderedService,
  Room,
  RoomBlock,
  Service,
  Shift,
  SignedEstimate,
  PlanTemplate,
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
  /** Вместе с выключенными. */
  discountPresets: DiscountPreset[];
  icd10: Diagnosis[];
  diarySnippets: { title: string; field: 'complaints' | 'objective' | 'treatment' | 'recommendations'; text: string }[];
  clinicAddress: string;
  markers: MarkerDef[];
  bookingScript: BookingScript;
  /** Действующие значения справочников, в порядке показа (РАС-06, РАС-07). */
  cancelReasons: string[];
  rescheduleReasons: string[];
  leadSources: string[];
  waitlistTaskTypes: string[];
  waitlistRemoveReasons: string[];
}

/** Короткая сводка активной жалобы: сетка и списки показывают метку, текст — карточка. */
export interface ComplaintBrief {
  text: string;
}

export interface AppointmentView extends Appointment {
  patientShortName: string;
  patientFullName: string;
  patientPhone: string;
  patientBirthDate: string;
  hasMedicalAlert: boolean;
  /** Системные + ручные маркеры пациента. */
  markers: MarkerCode[];
  activeComplaint?: ComplaintBrief;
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
  title: string;
  doctorId: string;
  status: TreatmentPlan['status'];
  doneCount: number;
  itemCount: number;
  totalKop: Kop;
  paidKop: Kop;
}

export interface FreeDaysQuery {
  from: string;
  to: string;
  durationMin: number;
  specialty?: string;
  doctorId?: string;
  /** Перенос: этот визит не занимает своё время, а прежнее время не предлагается. */
  movingId?: string;
}

export interface PatientSummary {
  patient: Patient;
  markers: MarkerCode[];
  hasMedicalAlert: boolean;
  debtKop: Kop;
  advanceKop: Kop;
  /** Есть ли в карточке почта и какая, без раскрытия: «s•••@mail.ru». Для тех, кому контакты не видны. */
  emailHint?: string;
  /** Незавершённые лечения: черновик, согласован, в работе. У пациента их может быть несколько (ПЛН-01 в ред. 21.12). */
  activePlans: PlanBrief[];
  upcoming: AppointmentView[];
  /** Пациент заполнил сам, ждёт проверки. Только с правом patient.edit. */
  submission?: PatientSubmission;
}

export interface PatientListItem {
  id: string;
  fullName: string;
  phone: string;
  birthDate: string;
  debtKop: Kop;
  advanceKop: Kop;
  cardNo: string;
  markers: MarkerCode[];
  activeComplaint?: ComplaintBrief;
}

/** Поле не передано — не меняется. representative: null — представитель больше не нужен. */
export type PatientPatch = Partial<
  Pick<Patient, 'lastName' | 'firstName' | 'middleName' | 'birthDate' | 'sex' | 'phone' | 'email' | 'address' | 'passport' | 'passportIssued' | 'inn'>
> & { representative?: Patient['representative'] | null };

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
  /** Жалоба со слов пациента; создаёт активную жалобу, привязанную к визиту. */
  complaint?: { text: string };
  /** Запись из листа ожидания: строка листа закрывается этим визитом. */
  waitlistId?: string;
  /** Запись в рамках лечения (позиция плана выбрана при записи): врачу при «Начать приём» план предложится сам. */
  planId?: string;
}

export interface WaitlistItem extends WaitlistEntry {
  patientName: string;
  patientPhone: string;
  doctorName?: string;
  markers: MarkerCode[];
}

/** Открытые — ещё ждут; закрытые — записан или снят (последние 500, свежие сверху). */
export interface WaitlistQuery {
  scope?: 'open' | 'closed' | 'all';
  patientId?: string;
}

export interface NewWaitlistInput {
  patientId: string;
  taskType: string;
  specialty: string;
  doctorId?: string;
  date: string;
  complaint?: string;
  note?: string;
}

/** Перенос в лист ожидания вместе с отменой: пациента и услугу сервер берёт из визита. */
export type CancelToWaitlist = Pick<NewWaitlistInput, 'taskType' | 'specialty' | 'doctorId' | 'date' | 'note'>;

/** Агрегат загрузки для месяца: GET /schedule/load. */
export interface DayLoad {
  date: string;
  shiftMin: number;
  busyMin: number;
  visits: number;
}

export interface ScheduleFilter {
  doctorId?: string;
  specialty?: string;
  roomId?: string;
}

export interface ToPayItem {
  appointmentId: string;
  patientId: string;
  patientName: string;
  doctorName: string;
  roomName: string;
  closedAt: Iso;
  visitDueKop: Kop;
  debtKop: Kop;
  /** Смену кассы держат только визиты её кабинета. */
  roomId: string;
  /** Пациент выбрал в киоске наличные, или киоск сейчас проводит оплату. */
  kiosk?: 'cash' | 'paying';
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
  /** Пациент выбрал наличные в киоске. */
  cashWanted?: boolean;
  /** Последний запрос разовой скидки на этот визит. */
  discountRequest?: { id: string; percent: number; status: 'pending' | 'approved' | 'declined'; decidedBy?: string };
}

export interface PayInput extends MoneyOperation {
  appointmentId: string;
  /** Типовая скидка или согласованная разовая. Размер знает сервер. */
  discountId?: string;
  tenders: Tender[];
  /** Сумма к оплате на экране, до скидки. */
  expectedDueKop: Kop;
  /** БА-5: электронный чек — только на адрес, который дал пациент. */
  /** На контакт из карточки: врач оплату принимает, но телефона и почты не видит. */
  eReceiptTo?: 'sms' | 'email';
}

/**
 * Один ключ на одно нажатие: повтор с ним вернёт прежний результат. С новым ключом операцию остановит сумма,
 * которую сотрудник видел на экране: если она изменилась, сервер отвечает DUE_CHANGED.
 */
export interface MoneyOperation {
  idempotencyKey: string;
}

export interface AdvanceInput extends MoneyOperation {
  patientId: string;
  tenders: { kind: PaymentMethod; amountKop: Kop }[];
  expectedAdvanceKop: Kop;
}

/** Погашение старого долга, можно частями. Аванс в долг не зачитывается. */
export interface DebtInput extends MoneyOperation {
  patientId: string;
  tenders: { kind: PaymentMethod; amountKop: Kop }[];
  expectedDebtKop: Kop;
}

/** Оплата, по которой ещё можно вернуть деньги. */
export interface Refundable {
  paymentId: string;
  at: Iso;
  kind: 'payment' | 'advance';
  leftKop: Kop;
  /** Без renderedServiceId — аванс. */
  lines: { renderedServiceId?: string; name: string; leftKop: Kop }[];
  /** Куда вернутся деньги, по порядку. */
  tenders: Tender[];
}

export interface RefundInput extends MoneyOperation {
  paymentId: string;
  lines: { renderedServiceId?: string; amountKop: Kop }[];
  reason: string;
  expectedLeftKop: Kop;
}

export type MethodSums = Record<PaymentMethod, Kop>;
export interface ShiftTotals {
  number: number;
  received: MethodSums;
  refunded: MethodSums;
}

/** КСС-07: чек, X- или Z-отчёт, который касса не напечатала. */
export interface FiscalProblem {
  id: string;
  number: string;
  createdAt: Iso;
  title: string;
  /** Какая касса не напечатала: коррекцию пробивает она же. */
  registerName: string;
  patientName?: string;
  amountKop: Kop;
  error?: string;
  /** Печатается, или чек коррекции уже отправлен. */
  inProgress: boolean;
}

export interface DiscountRequest {
  id: string;
  appointmentId: string;
  patientName: string;
  visitDueKop: Kop;
  percent: number;
  reason: string;
  requestedBy: string;
  requestedAt: Iso;
}

/** Касса (КСС): деньги, чеки, смена, скидки. */
export interface BillingApi {
  clinicStatus(): Promise<ClinicStatus>; // GET /cash-shifts/current
  toPay(): Promise<ToPayItem[]>; // GET /payments/queue
  paymentContext(appointmentId: string): Promise<PaymentContext>; // GET /appointments/{id}/payment
  /** Только услуги визита и только целиком: старый долг принимает payDebt, неоплаченный визит переводит в долг creditVisit. */
  pay(input: PayInput): Promise<Receipt[]>; // POST /payments (Idempotency-Key)
  payDebt(input: DebtInput): Promise<Receipt[]>; // POST /payments/debt (Idempotency-Key)
  creditVisit(appointmentId: string): Promise<Receipt>; // POST /payments/credit
  payAdvance(input: AdvanceInput): Promise<Receipt[]>; // POST /payments/advance (Idempotency-Key)
  refundable(patientId: string): Promise<Refundable[]>; // GET /patients/{id}/refundable
  refund(input: RefundInput): Promise<Receipt[]>; // POST /refunds (Idempotency-Key)
  receiptsOf(patientId: string): Promise<Receipt[]>; // GET /patients/{id}/receipts

  /** «Моя касса»: выбор действует на этом рабочем месте до выхода. */
  selectRegister(roomId: string): Promise<void>; // PUT /cash-shifts/register
  openCashShift(): Promise<void>; // POST /cash-shifts/open
  /** number — смена на экране: чужую, открытую следом, так не закрыть. */
  closeCashShift(number: number): Promise<void>; // POST /cash-shifts/close
  cashShiftTotals(): Promise<ShiftTotals>; // GET /cash-shifts/current/totals
  printXReport(): Promise<void>; // POST /cash-shifts/x-report
  fiscalProblems(): Promise<FiscalProblem[]>; // GET /fiscal/receipts/problems
  correctReceipt(id: string): Promise<void>; // POST /fiscal/receipts/{id}/correction

  addDiscountPreset(input: { name: string; percent: number; maxKop?: Kop }): Promise<void>; // POST /directories/discounts
  setDiscountPresetActive(id: string, active: boolean): Promise<void>; // PATCH /directories/discounts/{id}
  requestDiscount(appointmentId: string, percent: number, reason: string): Promise<{ requestId: string }>; // POST /discount-requests
  discountRequests(): Promise<DiscountRequest[]>; // GET /discount-requests
  decideDiscount(id: string, approve: boolean): Promise<void>; // POST /discount-requests/{id}/decision
}

export interface EncounterView {
  appointment: AppointmentView;
  encounter: Encounter;
  services: RenderedService[];
  charts: DentalChart[];
  medicalAlerts: string[];
  /** План лечения, в рамках которого идёт этот приём. Нет только у приёмов до правила «сначала план» (демо-история). */
  plan?: TreatmentPlan;
}

/**
 * Выбор лечения при «Начать приём» (ПЛН-05, решение владельца 21.12.2026).
 * plan — продолжаем лечение по существующему плану;
 * new  — новое лечение: создаётся план-черновик, и первый шаг приёма — его формирование.
 */
export type VisitTreatment = { kind: 'plan'; planId: string } | { kind: 'new'; title: string };

export interface StartVisitResult {
  planId: string;
  /** Куда вести врача: на формирование плана или сразу в приём. */
  next: 'plan' | 'visit';
}

export interface CloseEncounterInput {
  appointmentId: string;
  encounter: Encounter;
  services: Omit<RenderedService, 'id' | 'paidKop' | 'renderedAt' | 'patientId' | 'appointmentId'>[];
}

/** Расчёты по поставке. dueKop = 0 — оплачена полностью. */
export interface Payable {
  supplyId: string;
  supplier: string;
  invoiceNo: string;
  date: string;
  totalKop: Kop;
  dueKop: Kop;
  /** Из них закрыто зачётом предоплаты. */
  offsetKop: Kop;
  /** Цены сверены с накладной: без этого оплатить нельзя. */
  checked: boolean;
}

export interface FinanceView {
  /** С этой даты ведётся учёт; раньше операций быть не может. */
  startDate: string;
  accounts: (FinAccount & { balanceKop: Kop })[];
  operations: FinOperation[];
  payables: Payable[];
  /** Предоплаты поставщикам, ещё не зачтённые поставками. */
  prepayments: { supplier: string; leftKop: Kop }[];
  suppliers: string[];
  /** Период закрыт по эту дату включительно: операции в нём нельзя добавить и отменить. */
  closedThrough?: string;
}

export interface NewFinOperation {
  kind: FinKind;
  date: string;
  accountId: string;
  toAccountId?: string;
  amountKop: Kop;
  /** Перемещение: комиссия банка, удержана сверх amountKop со счёта-источника. */
  feeKop?: Kop;
  category?: string;
  counterparty?: string;
  comment?: string;
  supplyId?: string;
  idempotencyKey: string;
}

export interface MaterialsView {
  materials: Material[];
  warehouses: Warehouse[];
  suppliers: string[];
  /** Куда уходили заказы: адрес подставляется в следующее письмо. */
  supplierEmails?: Record<string, string>;
  batches: Batch[];
  orders: MaterialOrder[];
  supplies: Supply[];
  moves: StockMove[];
  inventories: Inventory[];
  /** Оприходования по инвентаризациям. */
  receipts: StockReceipt[];
  /** Кого можно назначить ответственным за инвентаризацию: работающие ассистенты и управляющие. */
  responsibles: { id: string; name: string }[];
}

export interface NewSupply {
  orderId?: string;
  supplier: string;
  invoiceNo: string;
  date: string;
  warehouseId: string;
  /** Без цены берётся цена из заказа или карточки материала. */
  lines: { materialId: string; packs: number; packPriceKop?: Kop; specs?: string }[];
}

export interface NewStockMove {
  kind: StockMoveKind;
  fromId: string;
  toId?: string;
  reason?: string;
  lines: { materialId: string; qty: number }[];
  /** Один на форму: повтор после обрыва связи не спишет товар второй раз. */
  idempotencyKey: string;
}

export interface NewInventory {
  warehouseId: string;
  responsibleId: string;
  comment?: string;
  /** Двойное нажатие не заведёт два документа. */
  idempotencyKey: string;
}

export interface NewFoundBatch {
  materialId: string;
  qty: number;
  /** Один на форму: повтор после обрыва связи не добавит находку второй раз. */
  idempotencyKey: string;
}

export interface OrderInput {
  supplier: string;
  comment?: string;
  /** Без цены берётся цена из карточки материала. */
  lines: { materialId: string; packs: number; packPriceKop?: Kop }[];
}
export type NewOrder = OrderInput & { idempotencyKey: string };

export type NewMaterial = Omit<Material, 'id'>;

/** Финансы и материалы (ФИН, МАТ). Ничего не удаляется: ошибка исправляется отменой с причиной. */
export interface ReportQuery {
  name: ReportName;
  /** Период включительно, YYYY-MM-DD. Для «Плана и факта» берётся месяц даты to. */
  from: string;
  to: string;
  /** Только для «Выручки». */
  by?: ReportBreakdown;
  /** Вид отчёта из REPORT_VIEWS; пусто — первый. */
  view?: string;
  /** «Выручка», «Оказанные услуги», «Скидки», «Посетившие пациенты». */
  doctorId?: string;
  /** Только для «Кассы за смену»; пусто — текущая смена. */
  shift?: number;
}

export interface CashShiftBrief {
  number: number;
  date: string;
  open: boolean;
}

export interface ReportsApi {
  report(q: ReportQuery): Promise<Report>; // GET /reports/{name}?from&to
  exportReport(q: ReportQuery): Promise<{ fileName: string; file: Blob }>; // GET /reports/{name}?from&to&format=xlsx (audit_log)
  cashShifts(): Promise<CashShiftBrief[]>; // GET /cash-shifts
  revenuePlan(month: string): Promise<RevenuePlanLine[]>; // GET /revenue-plans/{YYYY-MM}
  saveRevenuePlan(month: string, lines: RevenuePlanLine[]): Promise<void>; // PUT /revenue-plans/{YYYY-MM}
}

export interface BackofficeApi {
  finance(): Promise<FinanceView>; // GET /finance
  createFinOperation(input: NewFinOperation): Promise<void>; // POST /finance/operations (Idempotency-Key)
  cancelFinOperation(id: string, reason: string): Promise<void>; // POST /finance/operations/{id}/cancel

  offsetPrepayment(supplyId: string): Promise<void>; // POST /supplies/{id}/offset-prepayment
  closePeriod(through: string): Promise<void>; // POST /finance/periods/close
  reopenPeriod(reason: string): Promise<void>; // POST /finance/periods/reopen

  materials(): Promise<MaterialsView>; // GET /materials
  addMaterial(input: NewMaterial): Promise<void>; // POST /materials
  updateMaterial(id: string, patch: Pick<Material, 'name' | 'category' | 'minQty' | 'medicine' | 'implant' | 'specs' | 'packPriceKop'>): Promise<void>; // PATCH /materials/{id}
  addWarehouse(name: string): Promise<void>; // POST /warehouses
  createOrder(input: NewOrder): Promise<void>; // POST /material-orders (Idempotency-Key)
  /** revision — версия, которую видел сотрудник: если заказ успели изменить, правка не затрёт чужую. */
  updateOrder(id: string, input: OrderInput, revision: number): Promise<void>; // PATCH /material-orders/{id}
  /** Письмо поставщику. Адрес запоминается за поставщиком. */
  sendOrder(id: string, to: string, revision: number): Promise<void>; // POST /material-orders/{id}/send
  cancelOrder(id: string, reason: string): Promise<void>; // POST /material-orders/{id}/cancel
  createSupply(input: NewSupply): Promise<void>; // POST /supplies
  /** Исправить цены, пока управляющая их не сверила. */
  saveSupplyPrices(id: string, prices: { lineId: string; packPriceKop: Kop }[]): Promise<void>; // PATCH /supplies/{id}/prices
  /** Цены совпали с накладной: поставку можно оплатить. */
  checkSupplyPrices(id: string, prices: { lineId: string; packPriceKop: Kop }[]): Promise<void>; // POST /supplies/{id}/check-prices
  cancelSupply(id: string, reason: string): Promise<void>; // POST /supplies/{id}/cancel
  createStockMove(input: NewStockMove): Promise<void>; // POST /stock-moves (Idempotency-Key)
  cancelStockMove(id: string, reason: string): Promise<void>; // POST /stock-moves/{id}/cancel
  createInventory(input: NewInventory): Promise<{ id: string }>; // POST /inventories (Idempotency-Key): черновик с номером
  /** Только изменённые строки: двое считают один склад и не затирают друг друга. countedQty: null стирает цифру. */
  saveInventoryCounts(id: string, counts: { materialId: string; countedQty: number | null }[]): Promise<void>; // PATCH /inventories/{id}/counts
  addFoundBatch(id: string, input: NewFoundBatch): Promise<void>; // POST /inventories/{id}/found (Idempotency-Key)
  removeFoundBatch(id: string, foundId: string): Promise<void>; // DELETE /inventories/{id}/found/{foundId}
  /**
   * Обратно нельзя. Сама инвентаризация остатки не меняет, их меняют созданные ею документы:
   * списание недостачи и оприходование излишков и найденного. Причина обязательна, если есть недостача.
   */
  applyInventory(id: string, shortageCause?: string): Promise<void>; // POST /inventories/{id}/apply
  checkReceiptPrices(id: string, prices: { lineId: string; packPriceKop: Kop }[]): Promise<void>; // POST /stock-receipts/{id}/check-prices
  cancelInventory(id: string, reason: string): Promise<void>; // POST /inventories/{id}/cancel
}

export interface StaffView {
  employees: StaffMember[];
  users: UserAccount[];
  /** История изменений, свежие сверху. */
  events: StaffEvent[];
}

/** Временный пароль показывается один раз: сервер хранит только хэш. */
export interface IssuedPassword {
  login: string;
  password: string;
}

/** Сотрудники и пользователи (СОТ, АДМ-01). Ничего не удаляется: увольнение и блокировка обратимы. */
export interface StaffApi {
  staff(): Promise<StaffView>; // GET /employees + GET /users
  createEmployee(input: EmployeeInput, access?: AccessInput): Promise<IssuedPassword | undefined>; // POST /employees
  updateEmployee(id: string, input: EmployeeInput): Promise<void>; // PATCH /employees/{id}
  dismissEmployee(id: string, reason: string): Promise<void>; // POST /employees/{id}/dismiss (блокирует вход, отзывает сессии)
  rehireEmployee(id: string): Promise<void>; // POST /employees/{id}/rehire
  createUser(employeeId: string, access: AccessInput): Promise<IssuedPassword>; // POST /users
  updateUser(id: string, access: AccessInput): Promise<void>; // PATCH /users/{id} (смена ролей отзывает сессии)
  resetPassword(id: string): Promise<IssuedPassword>; // POST /users/{id}/reset-password
  setUserBlocked(id: string, blocked: boolean, reason?: string): Promise<void>; // POST /users/{id}/block | /unblock
}

/** Экраны в холле без сотрудника (ТБЛ-08). Управляет ими staff.manage, последние два метода вызывает само устройство. */
export interface DevicesApi {
  devices(): Promise<HallDevice[]>; // GET /devices
  createDevice(kind: DeviceKind, name: string): Promise<ConnectCode>; // POST /devices
  newDeviceCode(id: string): Promise<ConnectCode>; // POST /devices/{id}/code
  revokeDevice(id: string): Promise<void>; // DELETE /devices/{id}
  /** null — этот браузер не подключён как устройство. */
  thisDevice(): Promise<ThisDevice | null>; // GET /device
  connectDevice(code: string): Promise<void>; // POST /device/connect
}

export interface RosterView {
  period: RosterPeriod;
  rows: RosterRow[];
  /** Изменения табеля после утверждения, свежие сверху. Без права roster.manage список пуст: в причинах бывают личные сведения. */
  corrections: RosterCorrection[];
  /** Предстоящие визиты месяца, у которых врача нет в смене. */
  strandedVisits: { id: string; start: Iso; patientName: string; doctorName: string }[];
}

export interface RosterChange {
  month: string;
  employeeId: string;
  dates: string[];
  /** null — выходной. */
  cell: RosterCellInput | null;
  /** После утверждения обязательна; для «Другое» обязателен и комментарий. */
  reason?: string;
  comment?: string;
  /** Управляющая видела, что записанные пациенты останутся без врача. */
  confirmVisits?: boolean;
}

/** График работы и табель (ГРФ, РАС-02). Утверждённый месяц в черновик не возвращается. */
export interface RosterApi {
  roster(month: string): Promise<RosterView>; // GET /rosters/{month}
  changeRoster(input: RosterChange): Promise<{ changed: number }>; // POST /rosters/{month}/changes
  approveRoster(month: string, version: number): Promise<void>; // POST /rosters/{month}/approve
}

export interface PaySchemeRow {
  target: PayTarget;
  /** Должность или имя сотрудника. */
  label: string;
  position: Position;
  positionText: string;
  /** Кто считается по этой схеме сейчас. */
  people: string[];
  /** Все версии, поздние сверху. */
  versions: PaySchemeVersion[];
}

export interface PaySchemesView {
  /** Все должности штата, в том числе без схемы. */
  positions: PaySchemeRow[];
  /** Личные условия, в том числе уже отменённые. */
  personal: PaySchemeRow[];
  /** Работающие сотрудники, которым можно задать личные условия. */
  employees: { id: string; name: string; position: Position; positionText: string; /** Схема его должности. */ base: PayTarget }[];
  /** Текущий месяц и первый месяц, расчёт которого ещё не утверждён: раньше него схему менять нельзя. */
  month: string;
  firstOpenMonth: string;
}

export interface PaySchemeInput {
  target: PayTarget;
  /** YYYY-MM */
  from: string;
  /** null — вернуть сотрудника к схеме должности. */
  scheme: PayScheme | null;
}

/** Что изменится у людей, если применить схему к уже известному месяцу. */
export interface PayPreviewRow {
  name: string;
  /** null — сейчас схемы нет. */
  currentKop: Kop | null;
  nextKop: Kop;
  lines: PayLine[];
  issues: PayIssue[];
}

export interface PayAdjustment {
  id: string;
  employeeId: string;
  kind: AdjustmentKind;
  amountKop: Kop;
  comment: string;
  who: string;
}

export interface PayrollRow {
  employeeId: string;
  name: string;
  positionText: string;
  dismissedAt?: string;
  /** Личные условия вместо схемы должности. */
  personal: boolean;
  scheme: PayScheme | null;
  workDays: number;
  workMin: number;
  lines: PayLine[];
  issues: PayIssue[];
  adjustments: PayAdjustment[];
  totalKop: Kop;
}

export interface PayrollView {
  month: string;
  /** Месяцы, за которые есть табель, свежие сверху. */
  months: string[];
  /** open — считается по текущим данным; review — суммы закрыты и ждут проверки; approved — подтвердили все. */
  status: 'open' | 'review' | 'approved';
  /** Все проверяющие по порядку. Без by — ещё не подтвердил. */
  steps: { key: PayStepKey; by?: string; at?: Iso }[];
  /** Чья очередь. Пусто — расчёт утверждён. */
  next?: PayStepKey;
  /** Сейчас очередь того, кто смотрит. */
  canSign: boolean;
  /** Очередь его роли, но этот человек уже подтвердил расчёт в другой роли. */
  samePerson: boolean;
  /** Последний возврат, пока расчёт снова не отправили. */
  returned?: { by: string; at: Iso; reason: string };
  /** Месяц ещё идёт: табель взят по вчерашний день, сумма предварительная. */
  partial: boolean;
  rows: PayrollRow[];
  totalKop: Kop;
  /** Почему расчёт пока нельзя отправить на проверку. */
  blockers: string[];
  /** Смотрящий может вернуть расчёт на доработку. Утверждённый возвращает только руководитель, пока следующий месяц не отправлен. */
  canReturn: boolean;
}

/** Зарплата (ЗП): схемы оплаты и расчёт за месяц. Смотрят по праву payroll.view, меняет только payroll.manage. */
export interface PayrollApi {
  paySchemes(): Promise<PaySchemesView>; // GET /pay-schemes
  setPayScheme(input: PaySchemeInput): Promise<void>; // POST /pay-schemes
  /** Расчёт с новой схемой без сохранения. */
  previewPayScheme(input: { target: PayTarget; scheme: PayScheme; month: string }): Promise<PayPreviewRow[]>; // POST /pay-schemes/preview
  payroll(month: string): Promise<PayrollView>; // GET /payrolls/{month}
  addPayAdjustment(input: { month: string; employeeId: string; kind: AdjustmentKind; amountKop: Kop; comment: string }): Promise<void>; // POST /payrolls/{month}/adjustments
  removePayAdjustment(month: string, id: string): Promise<void>; // DELETE /payrolls/{month}/adjustments/{id}
  /** expectedTotalKop — итог на экране: если данные изменились, сервер отвечает TOTAL_CHANGED. */
  signPayroll(month: string, expectedTotalKop: Kop): Promise<void>; // POST /payrolls/{month}/sign
  returnPayroll(month: string, reason: string): Promise<void>; // POST /payrolls/{month}/return
}

export interface LeadSource {
  id: string;
  name: string;
  active: boolean;
}
export interface CancelReason extends LeadSource {
  forCancel: boolean;
  forReschedule: boolean;
}

export interface PricelistView {
  categories: ServiceCategory[];
  services: PricelistService[];
  /** Вместе с выключенными. */
  cancelReasons: CancelReason[];
  leadSources: LeadSource[];
  waitlistTaskTypes: LeadSource[];
  waitlistRemoveReasons: LeadSource[];
  /** Сколько диагнозов МКБ-10 можно выбрать. */
  icd10Count: number;
}

/** Прейскурант и справочники (ПРС, АДМ-02). Услуги уходят в архив, прошедшие цены неизменны. */
export interface PricelistApi {
  pricelist(): Promise<PricelistView>; // GET /services + /service-categories + /directories/*
  createService(input: ServiceInput): Promise<{ id: string }>; // POST /services (черновик)
  updateService(id: string, version: number, input: ServiceInput): Promise<void>; // PATCH /services/{id}
  activateServices(ids: string[]): Promise<void>; // POST /services/activate (и из архива)
  archiveService(id: string): Promise<void>; // POST /services/{id}/archive
  setServicePrice(id: string, priceKop: Kop, from: string): Promise<void>; // POST /services/{id}/prices
  cancelServicePrice(id: string, from: string): Promise<void>; // DELETE /services/{id}/prices/{from}
  /** id нет — новый раздел. */
  saveServiceCategory(input: { id?: string; name: string; direction?: Direction }): Promise<void>; // POST /service-categories, PATCH /{id}
  importPricelist(input: { rows: ImportRow[]; pricesFrom: string; dryRun: boolean }): Promise<ImportResult>; // POST /services/import
  addCancelReason(input: { name: string; forCancel: boolean; forReschedule: boolean }): Promise<void>; // POST /directories/cancel-reasons
  setCancelReasonActive(id: string, active: boolean): Promise<void>; // PATCH /directories/cancel-reasons/{id}
  addLeadSource(name: string): Promise<void>; // POST /directories/lead-sources
  setLeadSourceActive(id: string, active: boolean): Promise<void>; // PATCH /directories/lead-sources/{id}
  addWaitlistTaskType(name: string): Promise<void>; // POST /directories/waitlist-task-types
  setWaitlistTaskTypeActive(id: string, active: boolean): Promise<void>; // PATCH /directories/waitlist-task-types/{id}
  addWaitlistRemoveReason(name: string): Promise<void>; // POST /directories/waitlist-remove-reasons
  setWaitlistRemoveReasonActive(id: string, active: boolean): Promise<void>; // PATCH /directories/waitlist-remove-reasons/{id}
  importIcd10(rows: Icd10Row[]): Promise<{ available: number; added: number; changed: number }>; // POST /directories/icd10/import
}

/** Кто вошёл. Права складываются из всех ролей сотрудника. */
export interface Me {
  userId: string;
  name: string;
  roles: RoleCode[];
  permissions: Permission[];
  /** Для врача — он сам. В демо для ассистента — врач, с которым он работает в смене. */
  doctorId?: string;
  /** Выдан временный пароль: до смены закрыты все разделы. */
  mustChangePassword: boolean;
}

/** Вход и сессия (НФ-06). Пять неверных паролей закрывают вход на 15 минут. */
export interface AuthApi {
  me(): Promise<Me | null>; // GET /auth/me, null — вход не выполнен
  login(login: string, password: string): Promise<Me>; // POST /auth/login
  logout(): Promise<void>; // POST /auth/logout
  changePassword(currentPassword: string, newPassword: string): Promise<void>; // POST /auth/password
}

export interface MiniMisApi extends AuthApi, BackofficeApi, StaffApi, RosterApi, PayrollApi, ReportsApi, PricelistApi, BillingApi, DevicesApi {
  directory(): Promise<Directory>; // GET /directories/*
  day(date: string): Promise<DayGrid>; // GET /schedule/grid?from&to (один день)
  range(from: string, to: string): Promise<DayGrid[]>; // GET /schedule/grid?from&to
  load(from: string, to: string, filter: ScheduleFilter): Promise<DayLoad[]>; // GET /schedule/load?from&to&doctorId&specialty&roomId
  acknowledgeScript(appointmentId: string, version: number): Promise<void>; // POST /appointments/{id}/script-ack (audit_log)
  appointment(id: string): Promise<AppointmentView>; // GET /appointments/{id}
  /** Пациенты просят отменить визит, ответа ещё нет: визиты с сегодняшнего дня, по времени. */
  cancelRequests(): Promise<AppointmentView[]>; // GET /appointments/cancel-requests
  /** `waitlist` — только с `cancelled`: отмена и запись в лист ожидания проходят вместе или не проходят совсем. */
  setStatus(id: string, to: AppointmentStatus, version: number, reason?: string, waitlist?: CancelToWaitlist): Promise<void>; // POST /appointments/{id}/status
  resolveCancelRequest(id: string, accept: boolean): Promise<void>; // POST /appointments/{id}/cancel-request
  /** Дни периода со свободным временем под визит нужной длины. */
  freeDays(q: FreeDaysQuery): Promise<FreeDay[]>; // GET /schedule/free
  createAppointment(input: NewAppointmentInput): Promise<Appointment>; // POST /appointments
  reschedule(id: string, roomId: string, start: Iso, durationMin: number, version: number, reason: string): Promise<void>; // PATCH /appointments/{id}

  searchPatients(q: string): Promise<PatientListItem[]>; // GET /patients?q=
  patientSummary(id: string): Promise<PatientSummary>; // GET /patients/{id}
  /** Все записи пациента, свежие сверху. Без права patient.card.view — без услуг завершённых приёмов. */
  visitsOf(patientId: string): Promise<AppointmentView[]>; // GET /patients/{id}/appointments
  timeline(id: string): Promise<TimelineEvent[]>; // GET /patients/{id}/timeline
  createPatient(input: NewPatientInput): Promise<Patient>; // POST /patients
  updatePatient(id: string, patch: PatientPatch): Promise<void>; // PATCH /patients/{id}
  setMarkers(patientId: string, markers: MarkerCode[]): Promise<void>; // PUT /patients/{id}/markers
  addComplaint(patientId: string, text: string): Promise<Complaint>; // POST /patients/{id}/complaints
  resolveComplaint(patientId: string, complaintId: string, reason: string): Promise<void>; // POST /patients/{id}/complaints/{cid}/resolve
  /** Без параметров — открытые. */
  waitlist(q?: WaitlistQuery): Promise<WaitlistItem[]>; // GET /waitlist
  addToWaitlist(input: NewWaitlistInput): Promise<WaitlistEntry>; // POST /waitlist
  /** Перенести задачу на другой день. */
  moveWaitlistDate(id: string, date: string): Promise<void>; // POST /waitlist/{id}/date
  /** Причина — из справочника; для «Другое» комментарий обязателен. */
  removeFromWaitlist(id: string, reason: string, comment?: string): Promise<void>; // POST /waitlist/{id}/remove
  markDocument(patientId: string, kind: DocumentKind, action: 'sign' | 'scan'): Promise<void>; // POST /patients/{id}/documents
  /** Анкета здоровья: читается в составе карточки (patient.healthForm), пишет только врач. */
  saveHealthForm(patientId: string, answers: HealthAnswers): Promise<void>; // PUT /patients/{id}/health-form
  confirmHealthForm(patientId: string, version: number): Promise<void>; // POST /patients/{id}/health-form/confirm
  /** Предупреждение врача (ПАЦ-03): хранится отдельно от анкеты. Только врач. */
  addDoctorAlert(patientId: string, text: string): Promise<DoctorAlert>; // POST /patients/{id}/alerts
  removeDoctorAlert(patientId: string, alertId: string, reason: string): Promise<void>; // POST /patients/{id}/alerts/{aid}/remove
  /** Администратор сверил, что пациент ввёл сам: принятые поля переносятся в карточку, остальные отклоняются. */
  reviewSubmission(patientId: string, submissionId: string, accept: SubmissionField[], note?: string): Promise<void>; // POST /patients/{id}/submissions/{sid}/review
  /** НПМ-06: пациент отказался от напоминаний. Возвращает их новая подпись согласия. */
  stopReminders(patientId: string): Promise<void>; // POST /patients/{id}/reminders/stop
  sendHealthFormLink(patientId: string): Promise<void>; // POST /patients/{id}/health-form/link (SMS через шлюз)

  /** Табло в холле: только кабинеты, врачи и время записи. Сведений о пациентах в ответе нет. */
  board(): Promise<Board>; // GET /board
  /** Пригласить в кабинет или повторить приглашение (на табло снова прозвучит сигнал). */
  invite(appointmentId: string, version: number): Promise<void>; // POST /appointments/{id}/invite
  cancelInvite(appointmentId: string, version: number): Promise<void>; // DELETE /appointments/{id}/invite

  doctorDay(doctorId: string, date: string): Promise<AppointmentView[]>; // GET /schedule/doctors/{doctorId}?date=
  startVisit(appointmentId: string, treatment: VisitTreatment, emergencyReason?: string): Promise<StartVisitResult>; // POST /appointments/{id}/start {planId | newPlan}
  encounter(appointmentId: string): Promise<EncounterView>; // GET /encounters/{id}
  saveDraft(appointmentId: string, encounter: Encounter): Promise<Iso>; // PUT /encounters/{id}
  /** «Оплатить» в приёме: услуги записываются как счёт. Пока он не оплачен, врач может их менять. */
  billEncounter(input: Pick<CloseEncounterInput, 'appointmentId' | 'services'>): Promise<void>; // POST /encounters/{appointmentId}/bill
  closeEncounter(input: CloseEncounterInput): Promise<void>; // POST /encounters/{id}/close

  /** Отложить начатый приём и вернуться к нему. Дневник к этому моменту уже сохранён через saveDraft. */
  postponeVisit(appointmentId: string): Promise<void>; // POST /encounters/{id}/postpone
  resumeVisit(appointmentId: string): Promise<void>; // POST /encounters/{id}/resume
  /** Шаблоны врача: каждый видит только свои. */
  diaryTemplates(): Promise<DiaryTemplate[]>; // GET /diary-templates
  saveDiaryTemplate(title: string, texts: DiaryTemplate['texts']): Promise<void>; // POST /diary-templates
  deleteDiaryTemplate(id: string): Promise<void>; // DELETE /diary-templates/{id}
  planTemplates(): Promise<PlanTemplate[]>; // GET /plan-templates
  savePlanTemplate(title: string, planId: string): Promise<void>; // POST /plan-templates
  deletePlanTemplate(id: string): Promise<void>; // DELETE /plan-templates/{id}
  /** Добавить услуги шаблона в план. Услуги «на зуб» повторяются для каждого зуба из teeth. */
  applyPlanTemplate(planId: string, templateId: string, teeth: number[], appointmentId?: string): Promise<{ added: number; skipped: string[] }>; // POST /plans/{id}/apply-template
  /** Убрать из плана позицию, которую пациент ещё не подписал. */
  removePlanItem(planId: string, itemId: string): Promise<void>; // DELETE /plans/{id}/items/{itemId}
  /** Смета на почту. email — только если в карточке почты нет: она сохранится в карточку. */
  sendPlan(planId: string, version: number, email?: string): Promise<void>; // POST /plans/{id}/send

  /** План ведёт другой врач. Состав, цены и подписи пациента не меняются. */
  transferPlan(planId: string, doctorId: string, reason: string): Promise<void>; // POST /plans/{id}/transfer {doctorId, reason}
  plan(id: string): Promise<TreatmentPlan>; // GET /plans/{id}
  plansOf(patientId: string): Promise<TreatmentPlan[]>; // GET /plans?patientId=
  /** appointmentId — добавлено на приёме (быстрое изменение плана); после согласования позиция ждёт подписи пациента. */
  addPlanItem(planId: string, stage: string, serviceId: string, tooth: string, appointmentId?: string): Promise<void>; // POST /plans/{id}/items
  addPlanStage(planId: string, title: string): Promise<void>; // POST /plans/{id}/stages
  /** Подпись сметы или изменения. version — редакция, которую видели на экране: план изменился — VERSION_CONFLICT. */
  agreePlan(planId: string, version: number): Promise<void>; // POST /plans/{id}/agree
  signedEstimate(planId: string, revision: number): Promise<SignedEstimate>; // GET /plans/{id}/signed/{revision}
  chartsOf(patientId: string): Promise<DentalChart[]>; // GET /patients/{id}/dental-charts
  /** ПЛН-07: «Продолжить без лечения» — пациент отказался от лечения, в приёме только консультация. */
  declineTreatment(appointmentId: string): Promise<void>; // POST /encounters/{id}/decline-treatment
  /** ЗФ-05: формула правится в плане лечения. В идущем приёме снимок привязывается и к приёму. */
  saveChart(input: { patientId: string; planId: string; appointmentId?: string; teeth: Partial<Record<number, ToothStatus>> }): Promise<void>; // POST /dental-charts

  recalls(): Promise<RecallTask[]>; // GET /recalls
  /** Итог звонка. `nextDate` обязателен для `call_later`, `note` — для `declined`. */
  logRecall(id: string, outcome: RecallOutcome, nextDate?: string, note?: string): Promise<void>; // POST /recalls/{id}/attempts
  reminderSettings(): Promise<ReminderSettings>; // GET /notifications/settings
  saveReminderSettings(s: ReminderSettings): Promise<void>; // PUT /notifications/settings
  notificationLog(): Promise<NotificationLogEntry[]>; // GET /notifications
}
