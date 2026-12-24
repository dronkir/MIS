import type { paths } from '@minimis/api-client';
import { maskPhone } from '../../domain/masks';
import { ApiError, type AuthApi, type Me, type MiniMisApi, type RosterApi, type RosterView, type StaffApi } from '../contract';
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

/** Справочники собираются из разных блоков. Пустые появятся вместе со своим блоком: экраны, которым они нужны, пока не подключены. */
const directory: Pick<MiniMisApi, 'directory'> = {
  async directory() {
    const [rooms, employees] = await Promise.all([call(http.GET('/api/v1/directories/rooms')), call(http.GET('/api/v1/directories/doctors'))]);
    return {
      rooms,
      employees,
      services: [],
      discountPresets: [],
      icd10: [],
      diarySnippets: [],
      clinicAddress: '',
      markers: [],
      bookingScript: { version: 0, text: '', firstVisitText: '' },
    };
  },
};

/** Блоки, у которых уже есть сервер. Новый блок добавляет сюда свои методы. */
const connected: Partial<MiniMisApi> = { ...auth, ...staff, ...roster, ...directory };

/** Остальные методы честно отвечают, что сервера ещё нет: демо-данные рядом с настоящими недопустимы. */
export const httpApi = new Proxy(connected, {
  get: (target, name) => Reflect.get(target, name) ?? (() => Promise.reject(new ApiError('NOT_CONNECTED', 'Этот раздел ещё не подключён к серверу.'))),
}) as MiniMisApi;
