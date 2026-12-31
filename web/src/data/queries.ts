import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, DATA_SOURCE } from './api';
import { kioskCashbox } from './kiosk';
import { ApiError, type FreeDaysQuery, type ReportQuery, type ScheduleFilter } from './contract';

/** Ключи запросов в одном месте: инвалидация после мутаций не должна расходиться со списком запросов. */
export const qk = {
  directory: ['directory'] as const,
  clinicStatus: ['clinic-status'] as const,
  board: ['board'] as const,
  devices: ['devices'] as const,
  thisDevice: ['this-device'] as const,
  day: (date: string) => ['day', date] as const,
  appointment: (id: string) => ['appointment', id] as const,
  patients: (q: string) => ['patients', q] as const,
  patient: (id: string) => ['patient', id] as const,
  timeline: (id: string) => ['timeline', id] as const,
  visitsOf: (id: string) => ['visits-of', id] as const,
  doctorDay: (doctorId: string, date: string) => ['doctor-day', doctorId, date] as const,
  encounter: (id: string) => ['encounter', id] as const,
  plan: (id: string) => ['plan', id] as const,
  signedEstimate: (planId: string, revision: number) => ['signed-estimate', planId, revision] as const,
  plansOf: (patientId: string) => ['plans-of', patientId] as const,
  chartsOf: (patientId: string) => ['charts-of', patientId] as const,
  toPay: ['to-pay'] as const,
  payment: (id: string) => ['payment', id] as const,
  receiptsOf: (id: string) => ['receipts-of', id] as const,
  refundable: (id: string) => ['refundable', id] as const,
  shiftTotals: ['shift-totals'] as const,
  fiscalProblems: ['fiscal-problems'] as const,
  discountRequests: ['discount-requests'] as const,
  recalls: ['recalls'] as const,
  cancelRequests: ['cancel-requests'] as const,
  reminderSettings: ['reminder-settings'] as const,
  notificationLog: ['notification-log'] as const,
  range: (from: string, to: string) => ['range', from, to] as const,
  load: (from: string, to: string, f: ScheduleFilter) => ['load', from, to, f.doctorId ?? '', f.specialty ?? '', f.roomId ?? ''] as const,
  freeDays: (q: FreeDaysQuery) => ['free-days', q] as const,
  waitlist: ['waitlist'] as const,
  finance: ['finance'] as const,
  materials: ['materials'] as const,
  report: (q: ReportQuery) => ['report', q] as const,
  cashShifts: ['cash-shifts'] as const,
  cashDay: (date: string) => ['cash-day', date] as const,
  revenuePlan: (month: string) => ['revenue-plan', month] as const,
  staff: ['staff'] as const,
  pricelist: ['pricelist'] as const,
  roster: (month: string) => ['roster', month] as const,
  paySchemes: ['pay-schemes'] as const,
  payPreview: (q: unknown) => ['payroll', 'preview', q] as const,
  payroll: (month: string) => ['payroll', month] as const,
};

/** После любой операции с визитом, пациентом или деньгами пересчитываются все зависимые экраны. */
const OPERATIONAL_KEYS = [
  'board',
  'day',
  'appointment',
  'patient',
  'patients',
  'timeline',
  'visits-of',
  'doctor-day',
  'encounter',
  'plan',
  'plans-of',
  'plan-templates',
  'diary-templates',
  'charts-of',
  'to-pay',
  'payment',
  'receipts-of',
  'refundable',
  'clinic-status',
  'shift-totals',
  'fiscal-problems',
  'discount-requests',
  'recalls',
  'cancel-requests',
  'range',
  'load',
  'free-days',
  'waitlist',
  'finance',
  'materials',
  'report',
  'cash-shifts',
  'revenue-plan',
  'roster',
  'pay-schemes',
  'payroll',
];

export function useInvalidateOperational() {
  const qc = useQueryClient();
  return () => Promise.all(OPERATIONAL_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

export const useDirectory = () => useQuery({ queryKey: qk.directory, queryFn: api.directory, staleTime: 5 * 60_000 });
export const useClinicStatus = () => useQuery({ queryKey: qk.clinicStatus, queryFn: api.clinicStatus, refetchInterval: 30_000 });
export const useDay = (date: string) => useQuery({ queryKey: qk.day(date), queryFn: () => api.day(date), refetchInterval: 15_000 });
/** Окно табло открыто на втором экране и почти всегда не в фокусе, поэтому обновляется и в фоне. */
export const useBoard = () => useQuery({ queryKey: qk.board, queryFn: api.board, refetchInterval: 3_000, refetchIntervalInBackground: true });
export const useAppointment = (id: string, enabled = true) => useQuery({ queryKey: qk.appointment(id), queryFn: () => api.appointment(id), enabled });
export const usePatients = (q: string) =>
  useQuery({ queryKey: qk.patients(q), queryFn: () => api.searchPatients(q), placeholderData: (prev) => prev });
export const usePatientSummary = (id: string | undefined) =>
  useQuery({ queryKey: qk.patient(id ?? ''), queryFn: () => api.patientSummary(id!), enabled: Boolean(id) });
export const useTimeline = (id: string) => useQuery({ queryKey: qk.timeline(id), queryFn: () => api.timeline(id) });
export const useVisitsOf = (id: string) => useQuery({ queryKey: qk.visitsOf(id), queryFn: () => api.visitsOf(id) });
export const useDoctorDay = (doctorId: string, date: string) =>
  useQuery({ queryKey: qk.doctorDay(doctorId, date), queryFn: () => api.doctorDay(doctorId, date), refetchInterval: 15_000 });
export const useEncounter = (id: string) => useQuery({ queryKey: qk.encounter(id), queryFn: () => api.encounter(id) });
export const useSignedEstimate = (planId: string, revision: number) => useQuery({ queryKey: qk.signedEstimate(planId, revision), queryFn: () => api.signedEstimate(planId, revision) });
/** Шаблоны врача. Не загрузились — экран работает без них. */
export const useDiaryTemplates = (enabled: boolean) => useQuery({ queryKey: ['diary-templates'], queryFn: api.diaryTemplates, enabled });
export const usePlanTemplates = (enabled: boolean) => useQuery({ queryKey: ['plan-templates'], queryFn: api.planTemplates, enabled });
export const usePlan = (id: string) => useQuery({ queryKey: qk.plan(id), queryFn: () => api.plan(id) });
export const useChartsOf = (patientId: string | undefined) =>
  useQuery({ queryKey: qk.chartsOf(patientId ?? ''), queryFn: () => api.chartsOf(patientId!), enabled: Boolean(patientId) });
export const usePlansOf = (patientId: string, enabled = true) =>
  useQuery({ queryKey: qk.plansOf(patientId), queryFn: () => api.plansOf(patientId), enabled });
export const useToPay = (enabled = true) => useQuery({ queryKey: qk.toPay, queryFn: api.toPay, enabled, refetchInterval: 15_000 });
/** Киоск пока только в демо. */
export const useKioskCashbox = (enabled = true) => useQuery({ queryKey: ['kiosk-cashbox'], queryFn: kioskCashbox.state, enabled: enabled && DATA_SOURCE === 'demo', refetchInterval: 15_000 });
export const usePaymentContext = (id: string) => 
  // Ждём ответа управляющей на разовую скидку: он приходит с другого рабочего места.
  useQuery({ queryKey: qk.payment(id), queryFn: () => api.paymentContext(id), refetchInterval: (q) => (q.state.data?.discountRequest?.status === 'pending' ? 10_000 : false) });
export const useRefundable = (patientId: string) => useQuery({ queryKey: qk.refundable(patientId), queryFn: () => api.refundable(patientId) });
export const useShiftTotals = (enabled: boolean) => useQuery({ queryKey: qk.shiftTotals, queryFn: api.cashShiftTotals, enabled, refetchInterval: 30_000 });
/** Смены за день пока только в демо. */
export const useCashDay = (date: string, enabled: boolean) => useQuery({ queryKey: qk.cashDay(date), queryFn: () => api.cashDay(date), enabled: enabled && DATA_SOURCE === 'demo' });
export const useFiscalProblems = (enabled = true) => useQuery({ queryKey: qk.fiscalProblems, queryFn: api.fiscalProblems, enabled, refetchInterval: 15_000 });
export const useDiscountRequests = (enabled: boolean) => useQuery({ queryKey: qk.discountRequests, queryFn: api.discountRequests, enabled, refetchInterval: 15_000 });
export const useReceiptsOf = (patientId: string, enabled = true) =>
  useQuery({ queryKey: qk.receiptsOf(patientId), queryFn: () => api.receiptsOf(patientId), enabled });
export const useRecalls = (enabled = true) => useQuery({ queryKey: qk.recalls, queryFn: api.recalls, enabled });
/** Просят отменить визит: ответ на напоминание или просьба из кабинета на сайте. */
export const useCancelRequests = (enabled = true) =>
  useQuery({ queryKey: qk.cancelRequests, queryFn: api.cancelRequests, enabled, refetchInterval: 30_000 });
export const useReminderSettings = () => useQuery({ queryKey: qk.reminderSettings, queryFn: api.reminderSettings });
export const useNotificationLog = () => useQuery({ queryKey: qk.notificationLog, queryFn: api.notificationLog, refetchInterval: 30_000 });

/** Отказы, которые значат, что на экране устаревшие данные. */
const STALE_CODES = [
  'VERSION_CONFLICT',
  'INVALID_STATUS',
  'APPOINTMENT_OVERLAP',
  'INSUFFICIENT_FUNDS',
  'INSUFFICIENT_STOCK',
  'PERIOD_CLOSED',
  'ALREADY_PAID',
  'ALREADY_USED',
  'OVERPAY',
  'OVER_ORDER',
  'STOCK_CHANGED',
];

/** Мутация, после которой обновляются все операционные экраны. */
export function useOperationalMutation<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const invalidate = useInvalidateOperational();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => invalidate(),
    // Запись изменил кто-то другой: показываем её новое состояние сразу, не дожидаясь очередного опроса.
    onError: (e) => {
      if (e instanceof ApiError && STALE_CODES.includes(e.code)) void invalidate();
    },
  });
}
export const useRange = (from: string, to: string, enabled = true) =>
  useQuery({ queryKey: qk.range(from, to), queryFn: () => api.range(from, to), enabled, refetchInterval: 30_000 });
export const useLoad = (from: string, to: string, filter: ScheduleFilter, enabled = true) =>
  useQuery({ queryKey: qk.load(from, to, filter), queryFn: () => api.load(from, to, filter), enabled });
export const useFreeDays = (q: FreeDaysQuery, enabled = true) =>
  useQuery({ queryKey: qk.freeDays(q), queryFn: () => api.freeDays(q), enabled, refetchInterval: 30_000 });
export const useWaitlist = (enabled = true) => useQuery({ queryKey: qk.waitlist, queryFn: api.waitlist, enabled });
export const useFinance = () => useQuery({ queryKey: qk.finance, queryFn: api.finance, refetchInterval: 60_000 });
export const useMaterials = () => useQuery({ queryKey: qk.materials, queryFn: api.materials, refetchInterval: 60_000 });
export const useReport = (q: ReportQuery) =>
  useQuery({ queryKey: qk.report(q), queryFn: () => api.report(q), placeholderData: (prev) => (prev?.name === q.name ? prev : undefined), refetchInterval: 30_000 });
export const useCashShifts = (enabled: boolean) => useQuery({ queryKey: qk.cashShifts, queryFn: api.cashShifts, enabled });
export const useRevenuePlan = (month: string) => useQuery({ queryKey: qk.revenuePlan(month), queryFn: () => api.revenuePlan(month) });
/** Открытый список сам показывает, что код ввели на телевизоре. */
export const useDevices = () => useQuery({ queryKey: qk.devices, queryFn: api.devices, refetchInterval: 5_000 });
export const useThisDevice = () => useQuery({ queryKey: qk.thisDevice, queryFn: api.thisDevice, refetchInterval: 10_000, refetchIntervalInBackground: true });
export function useDevicesMutation<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: qk.devices }) });
}

export const useStaff = () => useQuery({ queryKey: qk.staff, queryFn: api.staff });
export const useRoster = (month: string) => useQuery({ queryKey: qk.roster(month), queryFn: () => api.roster(month) });

export const usePaySchemes = () => useQuery({ queryKey: qk.paySchemes, queryFn: api.paySchemes });
export const usePayroll = (month: string) => useQuery({ queryKey: qk.payroll(month), queryFn: () => api.payroll(month), placeholderData: (prev) => prev });
export const usePayPreview = (q: Parameters<typeof api.previewPayScheme>[0], enabled: boolean) =>
  useQuery({ queryKey: qk.payPreview(q), queryFn: () => api.previewPayScheme(q), enabled, placeholderData: (prev) => prev });

export const usePricelist = () => useQuery({ queryKey: qk.pricelist, queryFn: api.pricelist });
/** Прейскурант и справочники видны на всех экранах через общий справочник. */
export function usePricelistMutation<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: qk.pricelist }), qc.invalidateQueries({ queryKey: qk.directory })]),
  });
}

/** Изменения сотрудников меняют и справочник врачей, который иначе живёт в кэше всю сессию. */
export function useStaffMutation<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const qc = useQueryClient();
  const invalidate = useInvalidateOperational();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: qk.staff }), qc.invalidateQueries({ queryKey: qk.directory }), invalidate()]),
  });
}
