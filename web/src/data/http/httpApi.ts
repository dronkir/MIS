import type { components, paths } from '@minimis/api-client';
import { maskPhone } from '../../domain/masks';
import type { Patient } from '../../domain/types';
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

type PatientDto = components['schemas']['PatientDto'];
const toPatient = (p: PatientDto): Patient => ({ ...p, phone: maskPhone(p.phone) });

const patients = {
  searchPatients: async (q) => (await call(http.GET('/api/v1/patients', { params: { query: { q } } }))).map((p) => ({ ...p, phone: maskPhone(p.phone) })),
  async patientSummary(id) {
    const s = await call(http.GET('/api/v1/patients/{id}', byId(id)));
    // Визиты подключит блок «Запись», планы — «План и приём»: до них этих данных на сервере нет.
    return { ...s, patient: toPatient(s.patient), activePlans: [], upcoming: [] };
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
    await call(http.POST('/api/v1/patients/{id}/documents', { ...byId(id), body: { kind, action } }));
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

/** Справочники собираются из разных блоков. Пустые появятся вместе со своим блоком: экраны, которым они нужны, пока не подключены. */
const directory: Pick<MiniMisApi, 'directory'> = {
  async directory() {
    const [rooms, employees, markers] = await Promise.all([
      call(http.GET('/api/v1/directories/rooms')),
      call(http.GET('/api/v1/directories/doctors')),
      call(http.GET('/api/v1/directories/markers')),
    ]);
    return {
      rooms,
      employees,
      services: [],
      discountPresets: [],
      icd10: [],
      diarySnippets: [],
      clinicAddress: '',
      markers,
      bookingScript: { version: 0, text: '', firstVisitText: '' },
    };
  },
};

/** Блоки, у которых уже есть сервер. Новый блок добавляет сюда свои методы. */
const connected: Partial<MiniMisApi> = { ...auth, ...staff, ...patients, ...roster, ...directory };

/** Остальные методы честно отвечают, что сервера ещё нет: демо-данные рядом с настоящими недопустимы. */
export const httpApi = new Proxy(connected, {
  get: (target, name) => Reflect.get(target, name) ?? (() => Promise.reject(new ApiError('NOT_CONNECTED', 'Этот раздел ещё не подключён к серверу.'))),
}) as MiniMisApi;
