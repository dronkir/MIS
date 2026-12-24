import type { paths } from '@minimis/api-client';
import { maskPhone } from '../../domain/masks';
import { ApiError, type AuthApi, type Me, type MiniMisApi, type PricelistApi, type RosterApi, type RosterView, type StaffApi } from '../contract';
import { call, http } from './client';

type MeDto = paths['/api/v1/auth/me']['get']['responses']['200']['content']['application/json'];
const toMe = ({ doctorId, ...me }: MeDto): Me => ({ ...me, doctorId: doctorId ?? undefined });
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

const ofMonth = (month: string) => ({ params: { path: { month } } });
const roster: RosterApi = {
  // Вид ячейки сервер описывает одним типом, а экран — объединением: состав полей один и тот же.
  roster: async (month) => (await call(http.GET('/api/v1/rosters/{month}', ofMonth(month)))) as RosterView,
  changeRoster: ({ month, ...body }) => call(http.POST('/api/v1/rosters/{month}/changes', { ...ofMonth(month), body })),
  approveRoster: (month, version) => call(http.POST('/api/v1/rosters/{month}/approve', { ...ofMonth(month), body: { version } })),
};

const pricelist: PricelistApi = {
  async pricelist() {
    const [services, categories, cancelReasons, leadSources, icd10] = await Promise.all([
      call(http.GET('/api/v1/services')),
      call(http.GET('/api/v1/service-categories')),
      call(http.GET('/api/v1/directories/cancel-reasons')),
      call(http.GET('/api/v1/directories/lead-sources')),
      call(http.GET('/api/v1/directories/icd10')),
    ]);
    return { services, categories, cancelReasons, leadSources, icd10Count: icd10.length };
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
  importIcd10: (rows) => call(http.POST('/api/v1/directories/icd10/import', { body: { rows } })),
};

/** Общий справочник экранов. Чего на сервере ещё нет, то пусто: каждый блок добавляет своё. */
const directory: MiniMisApi['directory'] = async () => {
  const [rooms, employees, services, icd10, cancelReasons, leadSources] = await Promise.all([
    call(http.GET('/api/v1/directories/rooms')),
    call(http.GET('/api/v1/directories/doctors')),
    call(http.GET('/api/v1/directories/services')),
    call(http.GET('/api/v1/directories/icd10')),
    call(http.GET('/api/v1/directories/cancel-reasons')),
    call(http.GET('/api/v1/directories/lead-sources')),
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
    markers: [], // блок «Пациенты»
    clinicAddress: '', // блок «Запись», как и текст для пациента
    bookingScript: { version: 0, text: '', firstVisitText: '' },
    diarySnippets: [], // блок «План и приём»
    discountPresets: [], // блок «Касса»
  };
};

/** Блоки, у которых уже есть сервер. Новый блок добавляет сюда свои методы. */
const connected: Partial<MiniMisApi> = { ...auth, ...staff, ...roster, ...pricelist, directory };

/** Остальные методы честно отвечают, что сервера ещё нет: демо-данные рядом с настоящими недопустимы. */
export const httpApi = new Proxy(connected, {
  get: (target, name) => Reflect.get(target, name) ?? (() => Promise.reject(new ApiError('NOT_CONNECTED', 'Этот раздел ещё не подключён к серверу.'))),
}) as MiniMisApi;
