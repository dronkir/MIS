import type { HealthForm } from './healthForm';

/**
 * Доменные типы веб-клиента.
 *
 * Повторяют модель данных бэкенда (backend/migrations/0001_init.sql) в той форме,
 * в какой её отдаст API `/api/v1`. Когда эндпоинты появятся в OpenAPI, эти типы
 * заменяются на сгенерированные из `@minimis/api-client` (ADR-0003), а страницы
 * не меняются: они работают только через хуки из `data/queries.ts`.
 */

/** ISO 8601 с часовым поясом. */
export type Iso = string;
/** Деньги в целых копейках (раздел 4.1 архитектуры). */
export type Kop = number;

/** Статусы визита строго по enum `appointment_status` и РАС-05. Оплата — отдельный признак. */
export type AppointmentStatus =
  | 'booked'
  | 'confirmed'
  | 'arrived'
  | 'in_chair'
  | 'completed'
  | 'no_show'
  | 'cancelled';

export type RoleCode = 'admin' | 'operator' | 'doctor' | 'assistant' | 'manager' | 'accountant' | 'owner';

/** Права проверяются по permission, а не по имени роли (чек-лист PR). */
export type Permission =
  | 'schedule.view'
  | 'appointment.create'
  /** Перенести или отменить визит, обработать запрос на отмену. */
  | 'appointment.manage'
  /** Отметить «Пришёл» и «Не пришёл», оформить приход: только тот, кто видит пациента в клинике. */
  | 'appointment.arrive'
  | 'appointment.start'
  /** Контакты, записи и всё, что нужно для записи. Без медицинских сведений. */
  | 'patient.view'
  /** Полная карточка: паспорт, документы, история лечения, чеки. У оператора КЦ есть с 29.12. */
  | 'patient.card.view'
  /** Телефон, почта и адрес пациента. У врача этого права нет (решение 30.12). */
  | 'patient.contacts.view'
  | 'patient.edit'
  | 'patient.medical.view'
  | 'consent.ids.sign'
  | 'encounter.edit'
  | 'plan.view'
  | 'plan.edit'
  /** Передать план другому врачу. */
  | 'plan.transfer'
  | 'payment.create'
  | 'refund.create'
  | 'discount.approve'
  | 'settings.notifications'
  | 'doctor.day'
  /** Раздел «Финансы» целиком: только управляющая (решение 23.12). */
  | 'finance.manage'
  /** Раздел «Материалы»: управляющая и ассистент (решение 23.12). */
  | 'materials.manage'
  /** Видеть и менять закупочные цены: управляющая и ассистент (решение 30.12). Сверка с накладной открывает оплату, она под finance.manage. */
  | 'materials.cost.view'
  /** Раздел «Отчёты»: какие отчёты внутри, решают права ниже (матрица ролей ТЗ, раздел 2). */
  | 'report.view'
  /** Отчёты по всей клинике: выручка, загрузка, пациенты, план и факт, прошлые кассовые смены. */
  | 'report.clinic.view'
  /** Врач видит только свою выработку. */
  | 'report.own.view'
  /** Сотрудники и пользователи: создание, роли, блокировка. Только управляющая (решение 23.12). */
  | 'staff.manage'
  /** Схемы оплаты и расчёт зарплаты: только управляющая. Отдельно от «Сотрудников» и «Финансов», чтобы право можно было дать, например, бухгалтеру. */
  /** Видеть схемы оплаты и расчёт зарплаты. */
  | 'payroll.view'
  /** Настраивать схемы, вносить суммы и отправлять расчёт на проверку. */
  | 'payroll.manage'
  /** Проверить расчёт как бухгалтер. */
  | 'payroll.check'
  /** Утвердить расчёт как руководитель. */
  | 'payroll.approve'
  /** График работы: просмотр и черновик месяца. Только управляющая (решение 30.12). */
  | 'roster.edit'
  /** Утверждение графика и изменения табеля с причиной. Только управляющая. */
  | 'roster.manage'
  /** Прейскурант и справочники: услуги, цены, причины отмен, источники, МКБ-10. Только управляющая (ТЗ, раздел 2). */
  | 'pricelist.manage'
  /** Заполнить или подтвердить анкету здоровья с пациентом: только врач (решение 21.12). */
  | 'health_form.edit';

export interface Room {
  id: string;
  name: string;
}

export interface Employee {
  id: string;
  fullName: string;
  shortName: string;
  specialty: string;
  /** Год начала практики: стаж считается от него и не устаревает. */
  practiceSince?: number;
  /** Короткое описание врача для администратора, до 300 знаков. */
  bio?: string;
  /** Уволен: остаётся в истории и отчётах, для новой записи не предлагается. */
  dismissed?: boolean;
}

/** Маркер пациента. Системные ставит сервер, ручные — сотрудник из справочника. */
export type MarkerCode =
  | 'first'
  | 'debt'
  | 'medical'
  | 'child'
  | 'complaint'
  | 'vip'
  | 'staff'
  | 'mobility'
  | 'anxious'
  | 'no_calls';

export interface MarkerDef {
  code: MarkerCode;
  label: string;
  /** Короткая подпись для ячейки сетки. */
  short: string;
  tone: 'neutral' | 'info' | 'ok' | 'warn' | 'danger' | 'teal' | 'purple';
  system: boolean;
}

/** Жалоба при обращении (со слов пациента), не путать с полем дневника врача. */
export interface Complaint {
  id: string;
  text: string;
  status: 'active' | 'resolved';
  createdAt: Iso;
  createdBy: string;
  appointmentId?: string;
  resolvedAt?: Iso;
  resolveReason?: string;
}

export interface WaitlistEntry {
  id: string;
  patientId: string;
  /** Из справочника. Нет у задач, внесённых до 30.12.2026. */
  taskType?: string;
  specialty: string;
  /** Пусто — «любой врач специализации». */
  doctorId?: string;
  /** День, на который нужно записать (решение 29.12: одна дата вместо периода). */
  date: string;
  complaint?: string;
  /** Перенесён из отменённого визита: на что был записан и когда. */
  cancelledVisit?: { appointmentId: string; title: string; start: Iso };
  note?: string;
  status: 'waiting' | 'booked' | 'removed';
  createdAt: Iso;
  createdBy: string;
  appointmentId?: string;
  /** Чем закончилась: записан на визит или снят с причиной. */
  closed?: { at: Iso; by: string; reason?: string; comment?: string; visit?: { appointmentId: string; title: string; start: Iso } };
}

/** Обязательный текст, который оператор озвучивает после записи. */
export interface BookingScript {
  version: number;
  text: string;
  firstVisitText: string;
}

export interface Shift {
  doctorId: string;
  roomId: string;
  start: Iso;
  end: Iso;
}

/** Технический перерыв: запись в кабинет закрыта. */
export interface RoomBlock {
  roomId: string;
  start: Iso;
  end: Iso;
  reason: string;
}

/** Вид вмешательства, на который нужно отдельное ИДС (ст. 20 323-ФЗ). */
export type IdsKind = 'therapy' | 'endo' | 'ortho' | 'surgery' | 'hygiene';

/** Документ ИДС. «Первичный осмотр» подписывают до консультации, это не вид лечения из прейскуранта. */
export type ConsentKind = IdsKind | 'exam';

export interface Service {
  id: string;
  code: string;
  name: string;
  durationMin: number;
  priceKop: Kop;
  idsKind: IdsKind;
  /** Раздел прейскуранта («Пульпит», «Коронки (Премиум)»). */
  category?: string;
  /** Кратко для пациента (приложение, терминал): «Диагностика, анестезия, пломба». */
  summary?: string;
  /**
   * Состав услуги «под ключ». Услуга добавляется в план и приём целиком одной строкой
   * и одной ценой; состав только раскрывается на экране и печатается отдельным столбцом.
   */
  includes?: string[];
  /** Клиническая подсказка врачу (каналы, степень загрязнения). В печать не идёт. */
  doctorNote?: string;
  /** Консультация: единственное, что можно оказать, если пациент отказался от лечения (ПЛН-07). */
  consultation?: boolean;
  /** Кто оказывает, если это не следует из вида вмешательства (консультации разных врачей). */
  specialty?: string;
  /** В архиве: видна в старых планах и визитах, выбрать заново нельзя. */
  archived?: boolean;
}

export type DocumentKind =
  | 'contract'
  | 'pd_consent'
  | 'reminders_consent'
  | 'health_form'
  | `ids_${ConsentKind}`;

export interface PatientDocument {
  kind: DocumentKind;
  signedAt?: Iso;
  /** Кто отметил подписание (для ИДС — врач). */
  signedBy?: string;
  scanAttached: boolean;
}

export type ReminderChannel = 'max' | 'sms';

export interface DoctorAlert {
  id: string;
  text: string;
  createdAt: Iso;
  createdBy: string;
}

/** Что пациент может указать сам в киоске или приложении. В карточку попадает после проверки администратором. */
export type SubmissionData = Partial<Pick<Patient, 'phone' | 'email' | 'address' | 'passport' | 'passportIssued' | 'inn' | 'sex'>> & {
  representative?: Patient['representative'] | null;
};
export type SubmissionField = keyof SubmissionData;

export interface PatientSubmission {
  id: string;
  channel: 'link' | 'kiosk' | 'app';
  createdAt: Iso;
  data: SubmissionData;
}

export interface Patient {
  id: string;
  lastName: string;
  firstName: string;
  middleName: string;
  birthDate: string; // YYYY-MM-DD
  /** Пустая строка — пол ещё не указан (заполняется на приходе). */
  sex: 'М' | 'Ж' | '';
  phone: string;
  cardNo: string;
  source: string;
  createdAt: Iso;
  passport?: string;
  passportIssued?: string;
  address?: string;
  email?: string;
  inn?: string;
  representative?: { fullName: string; document: string };
  /**
   * Текст медпредупреждений: проблемы из анкеты здоровья (ответы «да» и «не знаю») и предупреждения врача.
   * Отдаётся API только при праве patient.medical.view.
   */
  medicalAlerts: string[];
  /** Предупреждения, которые внёс врач. Входят в medicalAlerts; анкета их не меняет (ПАЦ-03). */
  doctorAlerts: DoctorAlert[];
  /** Анкета здоровья. Отдаётся только при праве patient.medical.view; статус для остальных — в documents. */
  healthForm?: HealthForm;
  reminderChannel: ReminderChannel | null;
  documents: PatientDocument[];
  /** Ручные маркеры из справочника. Системные считает сервер. */
  markers: MarkerCode[];
  complaints: Complaint[];
  /** Аванс на лицевом счёте. Долг считается из начислений. */
  advanceKop: Kop;
}

export interface Appointment {
  id: string;
  patientId: string;
  doctorId: string;
  roomId: string;
  start: Iso;
  end: Iso;
  status: AppointmentStatus;
  title: string;
  serviceIds: string[];
  source?: string;
  firstVisit: boolean;
  /** Кто записал. Пусто у записей, созданных до появления поля. */
  createdBy?: string;
  /** Пациент ответил «2» / нажал «Отменить»: слот держится, пока администратор не решит. */
  cancelRequestedAt?: Iso;
  /** Когда визит подтверждён. Сбрасывается при переносе на другое время. */
  confirmedAt?: Iso;
  /** Сотрудник, который отметил подтверждение. Пусто — пациент сам ответил на напоминание. */
  confirmedBy?: string;
  arrivedAt?: Iso;
  /** Пациент отметился сам. Пусто — отметил администратор. */
  arrivedVia?: 'kiosk';
  /** Приглашён в кабинет: табло в холле показывает время записи. seq растёт с каждым приглашением. */
  called?: { at: Iso; seq: number };
  startedAt?: Iso;
  closedAt?: Iso;
  emergencyReason?: string;
  /** ПЛН-07: врач отметил «Продолжить без лечения» — в приёме доступна только консультация. */
  treatmentDeclinedAt?: Iso;
  /** Врач отложил начатый приём: дневник сохранён, закончит позже. Статус остаётся «В кресле». */
  postponedAt?: Iso;
  /** Услуги оплачены до закрытия приёма: состав больше не меняется. */
  servicesPaidAt?: Iso;
  /** Лечение (план), в рамках которого идёт визит. Выбирается при «Начать приём»; при записи — заранее, если известно. */
  planId?: string;
  cancelReason?: string;
  cancelledBy?: string;
  cancelledAt?: Iso;
  /** РАС-06: история переносов с причиной. */
  reschedules?: { at: Iso; fromStart: Iso; toStart: Iso; reason: string; who?: string }[];
  version: number;
}

/** Оказанная услуга (rendered_service). */
export interface RenderedService {
  id: string;
  appointmentId: string;
  patientId: string;
  serviceId: string;
  name: string;
  tooth?: string;
  qty: number;
  priceKop: Kop;
  source: 'plan' | 'pricelist';
  sourceNote: string;
  /** Состав услуги на момент добавления (снимок, как и цена): печать не меняется при правке прейскуранта. */
  includes?: string[];
  planItemId?: string;
  renderedAt: Iso;
  paidKop: Kop;
  /** Начисление переведено в долг чеком «Передача в кредит» / «Частичный расчёт и кредит». */
  creditedAt?: Iso;
  /** Скидка и возврат: priceKop остаётся ценой из сметы. */
  discountKop?: Kop;
}

/** sbp — только в старых чеках: СБП проходит через терминал вместе с картами (решение 30.12). */
export type PaymentMethod = 'cash' | 'card' | 'sbp';

export type FiscalAttribute =
  | 'Аванс'
  | 'Предоплата 100%'
  | 'Предоплата'
  | 'Полный расчёт'
  | 'Частичный расчёт и кредит'
  | 'Передача в кредит'
  | 'Оплата кредита'
  | 'Полный расчёт, зачёт предоплаты';

export interface ReceiptLine {
  name: string;
  amountKop: Kop;
  paidKop: Kop;
  attribute: FiscalAttribute;
}

export interface Receipt {
  id: string;
  number: string;
  createdAt: Iso;
  patientId: string;
  lines: ReceiptLine[];
  /** Деньги. Зачёт аванса сюда не входит: он в advanceKop. */
  tenders: { method: PaymentMethod; amountKop: Kop }[];
  advanceKop?: Kop;
  /** Возврат денег пациенту. */
  refund?: boolean;
  status: 'pending' | 'done' | 'needs_correction';
}

export type PlanStatus = 'draft' | 'agreed' | 'in_progress' | 'completed' | 'cancelled';

export interface PlanItem {
  id: string;
  stage: string;
  tooth: string;
  serviceId: string;
  name: string;
  /** Состав услуги на момент добавления (снимок, как и цена): печать не меняется при правке прейскуранта. */
  includes?: string[];
  /** Снимок: услуга могла уйти из прейскуранта в архив, а ИДС на неё всё равно нужен. */
  idsKind: IdsKind;
  consultation: boolean;
  priceKop: Kop;
  state: 'planned' | 'in_progress' | 'done';
  doneAt?: Iso;
  paidKop: Kop;
  /** Скидка и возврат: priceKop остаётся ценой из сметы. */
  discountKop?: Kop;
  /** Добавлено врачом на приёме (быстрое изменение плана, ПЛН-06). */
  addedOnVisit?: { appointmentId: string; at: Iso };
  /** Позиция добавлена после согласования плана и ждёт подписи пациента под изменением. Оказать её нельзя (ПЛН-06). */
  pendingSince?: Iso;
}

/** Подписанная версия сметы (ПЛН-03): 1 — первая подпись, дальше — подписи изменений. */
export interface SignedEstimateBrief {
  revision: number;
  signedAt: Iso;
  totalKop: Kop;
}

/** Смета ровно в том виде, в каком её подписал пациент. Не меняется никогда. */
export interface SignedEstimate extends SignedEstimateBrief {
  planNumber: number;
  title: string;
  patientId: string;
  patientName: string;
  doctorName: string;
  /** Кто отметил подпись пациента. */
  recordedBy: string;
  stages: { title: string; items: { id: string; code: string; name: string; tooth: string; includes: string[]; priceKop: Kop }[] }[];
}

export interface TreatmentPlan {
  id: string;
  number: number;
  /** Название лечения, как его выбирают при начале приёма: «Лечение и протезирование 46», «Острая боль 36». */
  title: string;
  patientId: string;
  doctorId: string;
  createdAt: Iso;
  agreedAt?: Iso;
  status: PlanStatus;
  stages: string[];
  items: PlanItem[];
  /** Меняется с каждой правкой состава. Печатается на смете и передаётся при подписи: подписать можно только то, что напечатали. */
  version: number;
  /** Подписанные версии сметы по порядку. */
  signed: SignedEstimateBrief[];
}

export type ToothStatus = 'H' | 'C' | 'P' | 'Pt' | 'Pd' | 'Cr' | 'Vk' | 'I' | 'R' | 'O' | 'U';

export interface DentalChart {
  id: string;
  patientId: string;
  appointmentId?: string;
  /** ЗФ-05: формула заполняется в плане лечения; снимок привязан к плану. */
  planId?: string;
  takenAt: Iso;
  teeth: Partial<Record<number, ToothStatus>>;
}

export interface Diagnosis {
  code: string;
  name: string;
  tooth?: string;
}

export interface Encounter {
  appointmentId: string;
  complaints: string;
  anamnesis: string;
  objective: string;
  treatment: string;
  recommendations: string;
  diagnoses: Diagnosis[];
  recallWeeks: number | null;
  draftSavedAt?: Iso;
  versions: number;
}

/** Тексты дневника, которые врач сохранил, чтобы не набирать заново. Диагнозов и данных пациента в шаблоне нет. */
export type DiaryField = 'complaints' | 'anamnesis' | 'objective' | 'treatment' | 'recommendations';
export interface DiaryTemplate {
  id: string;
  title: string;
  texts: Partial<Record<DiaryField, string>>;
}

/** Набор услуг врача для плана лечения. Цены не хранит: они берутся из прейскуранта при добавлении. */
export interface PlanTemplate {
  id: string;
  title: string;
  /** perTooth: услуга относится к зубу, номер выбирают при добавлении в план. */
  items: { stage: string; serviceId: string; name: string; perTooth: boolean }[];
}

export interface TimelineEvent {
  id: string;
  at: Iso;
  type: 'visit' | 'payment' | 'plan' | 'document';
  text: string;
  who: string;
  amountKop?: Kop;
  muted?: boolean;
}

export interface RecallTask {
  id: string;
  patientId: string;
  patientName: string;
  patientPhone: string;
  reason: string;
  dueDate: string;
  /** Маркер «Только сообщения, не звонить». */
  noCalls?: boolean;
  /** Звонки по этой задаче, по порядку. */
  attempts: RecallAttempt[];
}

export type RecallOutcome = 'no_answer' | 'call_later' | 'declined';
export interface RecallAttempt {
  at: Iso;
  by: string;
  outcome: RecallOutcome;
  note?: string;
}

export interface ReminderRule {
  code: 'visit_24h' | 'visit_2h' | 'recall';
  name: string;
  hint: string;
  unit: string;
  value: number;
  enabled: boolean;
  template: string;
}

export interface NotificationLogEntry {
  id: string;
  at: Iso;
  patientName: string;
  kind: string;
  channel: ReminderChannel | null;
  /** sent — шлюз принял, отчёта о доставке ещё нет. */
  status: 'queued' | 'sent' | 'delivered' | 'confirmed' | 'cancel_request' | 'failed' | 'opted_out';
  /** Почему не ушло. */
  error?: string;
}

export interface ReminderSettings {
  rules: ReminderRule[];
  quietFrom: string;
  quietTo: string;
  /** null — шлюз не подключён, напоминания не уходят. */
  smsProvider: string | null;
}

export interface ClinicStatus {
  cashShift: { open: boolean; number: number; openedAt: Iso; cashier: string; /** Открыта больше суток: касса чек не пробьёт. */ expired: boolean } | null;
  fiscalOnline: boolean;
  /** Кассы стоят в кабинетах врачей (решение 29.12). Смена и связь выше относятся к выбранной кассе; не выбрана ни одна — денег не принять. */
  registers?: { roomId: string; name: string; open: boolean; current: boolean }[];
  gatewayOnline: boolean;
}

/** Кассовая смена (cash_shift). Одна на рабочий день у каждой кассы. */
export interface CashShift {
  /** Кабинет, где стоит касса. */
  roomName?: string;
  number: number;
  openedAt: Iso;
  closedAt?: Iso;
  cashier: string;
  /** Итоги Z-отчёта ККТ, приходят при закрытии смены. */
  zReport?: Record<PaymentMethod, Kop>;
}

/** План выручки на месяц (revenue_plan). Без doctorId — план клиники. */
export interface RevenuePlanLine {
  doctorId?: string;
  amountKop: Kop;
}

export interface DiscountPreset {
  id: string;
  name: string;
  percent: number;
  /** Предел скидки на визит. */
  maxKop?: Kop;
  active: boolean;
}
