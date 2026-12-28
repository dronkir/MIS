/**
 * Демо-данные. Все люди, телефоны и документы вымышлены (правило репозитория:
 * реальных ПДн в коде и тестах нет). Дата «сегодня» в демо — 08.02.2027, 11:55.
 */
import { formWith, syncHealthForm } from '../../domain/healthForm';
import { addDays, clinicIso } from '../../domain/time';
import type {
  BookingScript,
  MarkerDef,
  WaitlistEntry,
  Appointment,
  AppointmentStatus,
  ClinicStatus,
  DentalChart,
  Diagnosis,
  DiscountPreset,
  Employee,
  Encounter,
  NotificationLogEntry,
  Patient,
  PatientSubmission,
  PatientDocument,
  PlanItem,
  RecallTask,
  Receipt,
  ReminderSettings,
  RenderedService,
  Room,
  RoomBlock,
  Service,
  Shift,
  TreatmentPlan,
} from '../../domain/types';
import { complexServices } from './catalog';

export const DEMO_TODAY = '2027-02-08';
export const DEMO_NOW = clinicIso(DEMO_TODAY, 11 * 60 + 55);

const at = (date: string, time: string) => {
  const [h, m] = time.split(':').map(Number);
  return clinicIso(date, h * 60 + m);
};
const today = (time: string) => at(DEMO_TODAY, time);
const rub = (n: number) => n * 100;

export const rooms: Room[] = [
  { id: 'r1', name: 'Кабинет 1' },
  { id: 'r2', name: 'Кабинет 2' },
];

export const employees: Employee[] = [
  {
    id: 'd-orlova',
    fullName: 'Орлова Татьяна Алексеевна',
    shortName: 'Орлова Т. А.',
    specialty: 'терапевт',
    practiceSince: 2009,
    bio: 'Лечение кариеса и каналов под микроскопом, эстетические реставрации. Спокойно работает с пациентами, которые боятся лечения.',
  },
  {
    id: 'd-belov',
    fullName: 'Белов Сергей Игоревич',
    shortName: 'Белов С. И.',
    specialty: 'ортопед',
    practiceSince: 2004,
    bio: 'Коронки, мосты, протезирование на имплантах. Ведёт сложные случаи полного восстановления зубного ряда.',
  },
  {
    id: 'd-zhukova',
    fullName: 'Жукова Мария Павловна',
    shortName: 'Жукова М. П.',
    specialty: 'хирург',
    practiceSince: 2015,
    bio: 'Удаление зубов любой сложности, в том числе зубов мудрости. Принимает пациентов с острой болью в день обращения.',
  },
  {
    id: 'd-novikov',
    fullName: 'Новиков Денис Романович',
    shortName: 'Новиков Д. Р.',
    specialty: 'хирург',
    practiceSince: 2012,
    bio: 'Имплантация и костная пластика. Первичная консультация с планом лечения и сметой.',
  },
];

/** Смены: утро 9–15, вечер 16–22, ежедневно кроме воскресенья, ±3 недели от демо-даты. */
export function buildShifts(): { shifts: Shift[]; blocks: RoomBlock[] } {
  const shifts: Shift[] = [];
  const blocks: RoomBlock[] = [];
  for (let i = -21; i <= 21; i++) {
    const date = addDays(DEMO_TODAY, i);
    if (new Date(`${date}T12:00:00+03:00`).getUTCDay() === 0) continue;
    shifts.push(
      { doctorId: 'd-orlova', roomId: 'r1', start: at(date, '09:00'), end: at(date, '15:00') },
      { doctorId: 'd-belov', roomId: 'r1', start: at(date, '16:00'), end: at(date, '22:00') },
      { doctorId: 'd-zhukova', roomId: 'r2', start: at(date, '09:00'), end: at(date, '15:00') },
      { doctorId: 'd-novikov', roomId: 'r2', start: at(date, '16:00'), end: at(date, '22:00') },
    );
    for (const roomId of ['r1', 'r2']) {
      blocks.push({ roomId, start: at(date, '15:00'), end: at(date, '16:00'), reason: 'Технический перерыв, запись закрыта' });
    }
  }
  return { shifts, blocks };
}

export const services: Service[] = [
  { id: 's-consult', consultation: true, code: 'A01.07.001', name: 'Консультация и осмотр', durationMin: 30, priceKop: rub(1500), idsKind: 'therapy' },
  { id: 's-consult-surg', consultation: true, specialty: 'хирург', code: 'B01.067.001', name: 'Консультация хирурга', durationMin: 30, priceKop: rub(1500), idsKind: 'therapy' },
  { id: 's-consult-ortho', consultation: true, specialty: 'ортопед', code: 'B01.066.001', name: 'Консультация ортопеда', durationMin: 45, priceKop: rub(1500), idsKind: 'therapy' },
  { id: 's-control', code: 'B01.065.002', name: 'Контрольный осмотр', durationMin: 30, priceKop: rub(800), idsKind: 'therapy' },
  { id: 's-caries', code: 'A16.07.002', name: 'Лечение кариеса, пломба', durationMin: 45, priceKop: rub(5500), idsKind: 'therapy' },
  { id: 's-restore', code: 'A16.07.003', name: 'Восстановление коронковой части', durationMin: 45, priceKop: rub(6200), idsKind: 'therapy' },
  { id: 's-anest', code: 'B01.003.004', name: 'Анестезия (артикаин)', durationMin: 0, priceKop: rub(1600), idsKind: 'therapy' },
  { id: 's-endo1', code: 'A16.07.008.1', name: 'Эндодонтическое лечение, 1-е посещение', durationMin: 60, priceKop: rub(7400), idsKind: 'endo' },
  { id: 's-endo2', code: 'A16.07.008.2', name: 'Эндодонтическое лечение, 2-е посещение', durationMin: 45, priceKop: rub(7900), idsKind: 'endo' },
  { id: 's-hyg', code: 'A16.07.051', name: 'Профгигиена', durationMin: 60, priceKop: rub(6000), idsKind: 'hygiene' },
  { id: 's-extract', code: 'A16.07.001.1', name: 'Удаление зуба', durationMin: 60, priceKop: rub(4900), idsKind: 'surgery' },
  { id: 's-extract-hard', code: 'A16.07.001.3', name: 'Удаление зуба сложное', durationMin: 90, priceKop: rub(10800), idsKind: 'surgery' },
  { id: 's-sutures', code: 'A16.07.097', name: 'Снятие швов', durationMin: 15, priceKop: rub(900), idsKind: 'surgery' },
  { id: 's-implant', code: 'A16.07.054', name: 'Имплантация', durationMin: 105, priceKop: rub(45000), idsKind: 'surgery' },
  { id: 's-impr', code: 'A02.07.010', name: 'Снятие слепков', durationMin: 45, priceKop: rub(3000), idsKind: 'ortho' },
  { id: 's-prep', code: 'A16.07.004.1', name: 'Препарирование под коронку', durationMin: 90, priceKop: rub(8000), idsKind: 'ortho' },
  { id: 's-crown', code: 'A16.07.004', name: 'Коронка металлокерамическая', durationMin: 60, priceKop: rub(21500), idsKind: 'ortho' },
  { id: 's-crown-try', code: 'A16.07.004.2', name: 'Коронка, примерка', durationMin: 60, priceKop: rub(0), idsKind: 'ortho' },
  ...complexServices,
];

/** Позиция плана из составной услуги: имя, цена и состав фиксируются снимком на момент добавления. */
const planItemOf = (id: string, stage: string, tooth: string, serviceId: string): PlanItem => {
  const svc = services.find((x) => x.id === serviceId)!;
  return { id, stage, tooth, serviceId, name: svc.name, includes: svc.includes && [...svc.includes], idsKind: svc.idsKind, consultation: Boolean(svc.consultation), priceKop: svc.priceKop, state: 'planned', paidKop: 0 };
};

const allSigned = (date: string, extra: PatientDocument[] = []): PatientDocument[] => [
  { kind: 'contract', signedAt: at(date, '10:00'), scanAttached: true },
  { kind: 'pd_consent', signedAt: at(date, '10:00'), scanAttached: true },
  { kind: 'reminders_consent', signedAt: at(date, '10:00'), scanAttached: true },
  ...extra,
];
const ids = (kind: PatientDocument['kind'], date: string): PatientDocument => ({
  kind,
  signedAt: at(date, '10:05'),
  signedBy: 'врач',
  scanAttached: true,
});

let phoneSeq = 10;
const simple = (
  id: string,
  lastName: string,
  firstName: string,
  middleName: string,
  sex: 'М' | 'Ж',
  birthDate: string,
  extraIds: PatientDocument['kind'][] = ['ids_therapy'],
): Patient => ({
  id,
  lastName,
  firstName,
  middleName,
  sex,
  birthDate,
  phone: `+7 900 000-00-${String(phoneSeq++).padStart(2, '0')}`,
  cardNo: `000${100 + phoneSeq}`,
  source: 'Звонок',
  createdAt: at('2027-01-20', '10:00'),
  markers: [],
  complaints: [],
  medicalAlerts: [],
  doctorAlerts: [],
  reminderChannel: 'sms',
  documents: allSigned('2027-01-20', extraIds.map((k) => ids(k, '2027-01-20'))),
  healthForm: formWith({}, { filledAt: at('2027-01-20', '10:10'), source: 'doctor', filledBy: 'врач' }),
  advanceKop: 0,
});

export const patients: Patient[] = [
  {
    id: 'p-smirnova',
    lastName: 'Смирнова',
    firstName: 'Елена',
    middleName: 'Викторовна',
    sex: 'Ж',
    birthDate: '1992-05-14',
    phone: '+7 900 000-00-01',
    cardNo: '000127',
    source: 'Звонок',
    createdAt: at('2027-02-03', '11:50'),
    passport: '45 00 000001',
    passportIssued: 'ГУ МВД России по г. Москве, 15.06.2012',
    address: 'г. Москва, ул. Примерная, д. 1, кв. 1',
    email: '',
    markers: [],
    complaints: [],
    medicalAlerts: [],
    doctorAlerts: [],
    // Заполнила онлайн по ссылке из SMS, врач подтвердил на первом приёме.
    healthForm: formWith(
      { allergy_anesthetic: 'лидокаин', hypertension: true },
      { filledAt: at('2027-02-02', '20:15'), source: 'patient_online', filledBy: 'пациент', confirmedAt: at('2027-02-03', '12:00'), confirmedBy: 'Орлова Т. А.' },
    ),
    reminderChannel: 'telegram',
    documents: [
      { kind: 'contract', signedAt: at('2027-02-03', '11:55'), scanAttached: true },
      { kind: 'pd_consent', signedAt: at('2027-02-03', '11:55'), scanAttached: true },
      { kind: 'reminders_consent', signedAt: at('2027-02-03', '11:55'), scanAttached: true },
      { kind: 'ids_therapy', signedAt: at('2027-02-03', '12:02'), signedBy: 'Орлова Т. А.', scanAttached: true },
      { kind: 'ids_endo', signedAt: at('2027-02-05', '11:02'), signedBy: 'Орлова Т. А.', scanAttached: true },
    ],
    advanceKop: 0,
  },
  {
    id: 'p-lebedev',
    lastName: 'Лебедев',
    firstName: 'Павел',
    middleName: 'Андреевич',
    sex: 'М',
    birthDate: '1992-09-21',
    phone: '+7 900 000-00-02',
    cardNo: '000141',
    source: 'Сайт',
    createdAt: at('2027-02-04', '15:20'),
    markers: [],
    complaints: [],
    medicalAlerts: [],
    doctorAlerts: [],
    reminderChannel: null,
    documents: [],
    advanceKop: 0,
  },
  {
    id: 'p-kovaleva',
    lastName: 'Ковалёва',
    firstName: 'Анна',
    middleName: 'Сергеевна',
    sex: 'Ж',
    birthDate: '1991-03-12',
    phone: '+7 900 000-77-01',
    cardNo: '000098',
    source: 'Мобильное приложение',
    createdAt: at('2027-01-15', '10:00'),
    markers: [],
    complaints: [],
    medicalAlerts: [],
    doctorAlerts: [],
    // Заполнила онлайн накануне визита, врач ещё не подтвердил.
    healthForm: formWith({}, { filledAt: at('2027-02-07', '21:40'), source: 'patient_online', filledBy: 'пациент' }),
    reminderChannel: 'sms',
    documents: allSigned('2027-01-15', [ids('ids_therapy', '2027-01-15')]),
    advanceKop: rub(5000),
  },
  {
    id: 'p-kovalev',
    lastName: 'Ковалёв',
    firstName: 'Игорь',
    middleName: 'Петрович',
    sex: 'М',
    birthDate: '1985-07-04',
    phone: '+7 900 000-77-02',
    cardNo: '000099',
    source: 'Звонок',
    createdAt: at('2027-01-16', '10:00'),
    markers: [],
    complaints: [],
    medicalAlerts: [],
    doctorAlerts: [{ id: 'al-kovalev', text: 'Обморок при анестезии', createdAt: at('2027-01-28', '13:40'), createdBy: 'Орлова Т. А.' }],
    // Анкете больше года: врач перепроверяет с пациентом.
    healthForm: formWith({ diabetes: '2 типа, метформин' }, { filledAt: at('2025-11-10', '10:00'), source: 'doctor', filledBy: 'Орлова Т. А.' }),
    reminderChannel: 'sms',
    documents: allSigned('2027-01-16', [ids('ids_therapy', '2027-01-16')]),
    advanceKop: 0,
  },
  { ...simple('p-andreeva', 'Андреева', 'Ольга', 'Николаевна', 'Ж', '1979-11-02', ['ids_therapy', 'ids_surgery']),
    healthForm: formWith(
      { anticoagulants: 'варфарин' },
      { filledAt: at('2027-01-20', '10:10'), source: 'doctor', filledBy: 'Орлова Т. А.' },
      ['bisphosphonates'],
    ),
  },
  simple('p-kuznetsov', 'Кузнецов', 'Алексей', 'Ильич', 'М', '1988-01-30'),
  simple('p-morozova', 'Морозова', 'Ирина', 'Олеговна', 'Ж', '1995-04-18'),
  simple('p-volkova', 'Волкова', 'Наталья', 'Андреевна', 'Ж', '1983-08-09'),
  simple('p-sokolov', 'Соколов', 'Глеб', 'Викторович', 'М', '1990-12-12', ['ids_therapy', 'ids_endo']),
  simple('p-popova', 'Попова', 'Людмила', 'Сергеевна', 'Ж', '1967-02-25', ['ids_therapy', 'ids_ortho']),
  simple('p-fedorov', 'Фёдоров', 'Кирилл', 'Олегович', 'М', '1975-06-06'),
  simple('p-egorova', 'Егорова', 'Дарья', 'Михайловна', 'Ж', '1986-10-10', ['ids_therapy', 'ids_ortho']),
  simple('p-titov', 'Титов', 'Виктор', 'Павлович', 'М', '1959-03-03', ['ids_therapy', 'ids_ortho']),
  simple('p-grigoriev', 'Григорьев', 'Юрий', 'Антонович', 'М', '1993-07-21', ['ids_therapy', 'ids_hygiene']),
  simple('p-pavlov', 'Павлов', 'Роман', 'Евгеньевич', 'М', '1999-09-01'),
  simple('p-orlov', 'Орлов', 'Фёдор', 'Ильич', 'М', '1981-05-05', ['ids_therapy', 'ids_surgery']),
  simple('p-krylova', 'Крылова', 'Алина', 'Романовна', 'Ж', '1984-12-24', ['ids_therapy', 'ids_surgery']),
  simple('p-zaitsev', 'Зайцев', 'Максим', 'Олегович', 'М', '1997-03-15', ['ids_therapy', 'ids_hygiene']),
  simple('p-medvedeva', 'Медведева', 'Светлана', 'Игоревна', 'Ж', '1990-08-08'),
  simple('p-borisov', 'Борисов', 'Евгений', 'Дмитриевич', 'М', '1978-04-04', ['ids_therapy', 'ids_endo']),
  simple('p-ershov', 'Ершов', 'Илья', 'Сергеевич', 'М', '1989-11-11'),
  // Записалась впервые, данных и документов ещё нет: полный путь в киоске и на «Оформлении прихода».
  { ...simple('p-nikitina', 'Никитина', 'Мария', 'Павловна', 'Ж', '1994-06-17', []), phone: '+7 900 000-00-03', sex: '', source: 'Сайт', createdAt: at('2027-02-07', '19:40'), reminderChannel: null, documents: [], healthForm: undefined },
];

/** Медпредупреждения и статус документа «Анкета здоровья» считаются из самой анкеты, как на сервере. */
for (const p of patients) syncHealthForm(p);

// Медведева отказалась от рассылок.
patients.find((p) => p.id === 'p-medvedeva')!.reminderChannel = null;

// Маркеры и жалобы при обращении (замечания 4–6 от 08.12).
const patch = (id: string, f: (p: Patient) => void) => f(patients.find((p) => p.id === id)!);
patch('p-smirnova', (p) => {
  p.markers = ['anxious'];
  p.complaints = [
    { id: 'c-1', text: 'Ноет зуб справа внизу, реагирует на холодное', status: 'active', createdAt: at('2027-02-03', '11:40'), createdBy: 'Иванова А.' },
  ];
});
patch('p-kovalev', (p) => {
  p.markers = ['vip'];
});
patch('p-andreeva', (p) => {
  p.markers = ['mobility', 'no_calls'];
  p.complaints = [
    { id: 'c-2', text: 'Острая боль, отёк щеки слева со вчерашнего вечера', status: 'active', createdAt: today('08:40'), createdBy: 'Иванова А.' },
  ];
});
patch('p-kuznetsov', (p) => {
  p.complaints = [
    { id: 'c-3', text: 'Выпала пломба', status: 'active', createdAt: at('2027-02-06', '17:10'), createdBy: 'Иванова А.' },
    { id: 'c-4', text: 'Кровоточат дёсны', status: 'resolved', createdAt: at('2026-11-02', '10:00'), createdBy: 'Иванова А.', resolvedAt: at('2026-11-10', '12:00'), resolveReason: 'Закрыта приёмом' },
  ];
});
patch('p-popova', (p) => {
  p.markers = ['staff'];
});
patch('p-pavlov', (p) => {
  p.complaints = [{ id: 'c-5', text: 'Сломался зуб, острый край режет язык', status: 'active', createdAt: today('09:15'), createdBy: 'Иванова А.' }];
});

/** Пациент заполнил данные сам в приложении: администратор сверяет их на приходе. */
export const submissions: Record<string, PatientSubmission> = {
  'p-lebedev': {
    id: 'sub-lebedev',
    channel: 'app',
    createdAt: at('2027-02-07', '20:30'),
    data: { phone: '+7 900 000-00-02', passport: '45 00 000002', passportIssued: 'ГУ МВД России по г. Москве, 10.10.2012', address: 'г. Москва, ул. Примерная, д. 2, кв. 2', email: 'lebedev@example.test' },
  },
};

export const markers: MarkerDef[] = [
  { code: 'complaint', label: 'Активная жалоба', short: 'Жалоба', tone: 'warn', system: true },
  { code: 'medical', label: 'Медпредупреждение', short: '!', tone: 'danger', system: true },
  { code: 'first', label: 'Первичный пациент', short: 'Перв.', tone: 'teal', system: true },
  { code: 'debt', label: 'Есть долг', short: 'Долг', tone: 'warn', system: true },
  { code: 'child', label: 'Ребёнок, приходит с представителем', short: 'Реб.', tone: 'info', system: true },
  { code: 'vip', label: 'VIP', short: 'VIP', tone: 'purple', system: false },
  { code: 'staff', label: 'Сотрудник клиники или родственник', short: 'Сотр.', tone: 'info', system: false },
  { code: 'mobility', label: 'Маломобильный: нужна помощь, без лестниц', short: 'Мал.', tone: 'info', system: false },
  { code: 'anxious', label: 'Боится лечения', short: 'Страх', tone: 'neutral', system: false },
  { code: 'no_calls', label: 'Только сообщения, не звонить', short: 'Без звонков', tone: 'neutral', system: false },
];

export const bookingScript: BookingScript = {
  version: 1,
  text:
    'Вы записаны к врачу {doctor} ({specialty}) на {date} в {time}. Адрес: {address}. ' +
    'Предварительная стоимость: {price}, точную сумму назовёт врач после осмотра. ' +
    'Если планы изменятся, пожалуйста, предупредите нас не позднее чем за 24 часа. ' +
    'Накануне придёт напоминание — ответьте на него, чтобы подтвердить визит.',
  firstVisitText:
    'Вы у нас впервые: приходите за 10–15 минут, чтобы оформить договор и согласия. Возьмите паспорт; ' +
    'если записываете ребёнка — свидетельство о рождении и паспорт родителя.',
};

export const waitlist: WaitlistEntry[] = [
  {
    id: 'w-1',
    patientId: 'p-orlov',
    specialty: 'хирург',
    doctorId: 'd-novikov',
    periodFrom: DEMO_TODAY,
    periodTo: addDays(DEMO_TODAY, 7),
    complaint: 'Консультация по имплантации',
   
    note: 'Удобно после 18:00',
    status: 'waiting',
    createdAt: at('2027-02-05', '16:20'),
    createdBy: 'Иванова А.',
  },
  {
    id: 'w-2',
    patientId: 'p-pavlov',
    specialty: 'хирург',
    periodFrom: DEMO_TODAY,
    periodTo: addDays(DEMO_TODAY, 2),
    complaint: 'Сломался зуб, острый край режет язык',
   
    note: 'Любой хирург, готов прийти по звонку за 30 минут',
    status: 'waiting',
    createdAt: today('09:15'),
    createdBy: 'Иванова А.',
  },
  {
    id: 'w-3',
    patientId: 'p-egorova',
    specialty: 'ортопед',
    doctorId: 'd-belov',
    periodFrom: addDays(DEMO_TODAY, 3),
    periodTo: addDays(DEMO_TODAY, 14),
    note: 'Хочет только к Белову, по субботам',
    status: 'waiting',
    createdAt: at('2027-02-07', '12:00'),
    createdBy: 'Иванова А.',
  },
  {
    id: 'w-4',
    patientId: 'p-borisov',
    specialty: 'терапевт',
    doctorId: 'd-orlova',
    periodFrom: addDays(DEMO_TODAY, 1),
    periodTo: addDays(DEMO_TODAY, 9),
    complaint: 'Выпала пломба',
    status: 'waiting',
    createdAt: at('2027-02-06', '13:30'),
    createdBy: 'Иванова А.',
  },
  {
    id: 'w-5',
    patientId: 'p-krylova',
    specialty: 'хирург',
    doctorId: 'd-zhukova',
    periodFrom: addDays(DEMO_TODAY, 4),
    periodTo: addDays(DEMO_TODAY, 12),
    complaint: 'Консультация по имплантации',
    status: 'waiting',
    createdAt: at('2027-02-07', '15:45'),
    createdBy: 'Иванова А.',
  },
  {
    id: 'w-6',
    patientId: 'p-ershov',
    specialty: 'терапевт',
    periodFrom: addDays(DEMO_TODAY, 2),
    periodTo: addDays(DEMO_TODAY, 8),
    complaint: 'Выпала пломба',
    note: 'Любой терапевт, только утром',
    status: 'waiting',
    createdAt: today('10:05'),
    createdBy: 'Иванова А.',
  },
];

let apptSeq = 0;
const appt = (
  patientId: string,
  doctorId: string,
  roomId: string,
  start: string,
  minutes: number,
  title: string,
  serviceIds: string[],
  status: AppointmentStatus,
  extra: Partial<Appointment> = {},
): Appointment => {
  const [h, m] = start.slice(11, 16).split(':').map(Number);
  return {
    id: `a${++apptSeq}`,
    patientId,
    doctorId,
    roomId,
    start,
    end: clinicIso(start.slice(0, 10), h * 60 + m + minutes),
    status,
    title,
    serviceIds,
    firstVisit: false,
    version: 1,
    ...extra,
  };
};

export const appointments: Appointment[] = [
  // История Смирновой
  appt('p-smirnova', 'd-orlova', 'r1', at('2027-02-03', '12:00'), 30, 'Консультация · первый визит', ['s-consult'], 'completed', { firstVisit: true, closedAt: at('2027-02-03', '12:35'), planId: 'plan-12' }),
  appt('p-smirnova', 'd-orlova', 'r1', at('2027-02-05', '11:00'), 60, 'Эндо 46, 1-й этап', ['s-endo1'], 'completed', { closedAt: at('2027-02-05', '12:05'), planId: 'plan-12' }),
  // Сегодня, кабинет 1
  appt('p-kuznetsov', 'd-orlova', 'r1', today('09:00'), 45, 'Лечение кариеса 36', ['s-caries'], 'completed', { closedAt: today('09:44') }),
  appt('p-morozova', 'd-orlova', 'r1', today('09:45'), 60, 'Пломба 24, 25', ['s-caries'], 'completed', { closedAt: today('10:47') }),
  appt('p-smirnova', 'd-orlova', 'r1', today('11:00'), 45, 'Эндо 46, 2-й этап', ['s-endo2'], 'completed', { startedAt: today('11:04'), closedAt: today('11:52'), planId: 'plan-12' }),
  appt('p-lebedev', 'd-orlova', 'r1', today('12:00'), 30, 'Консультация · первый визит', ['s-consult'], 'confirmed', { firstVisit: true, source: 'Сайт', confirmedAt: at('2027-02-07', '12:04') }),
  appt('p-volkova', 'd-orlova', 'r1', today('12:30'), 60, 'Пломба 11', ['s-caries'], 'booked', { cancelRequestedAt: today('11:43') }),
  // Пришёл заранее; у него два незавершённых лечения — демо выбора плана при «Начать приём» (ПЛН-05).
  appt('p-sokolov', 'd-orlova', 'r1', today('13:45'), 75, 'Эндо 26', ['s-endo1'], 'arrived', { arrivedAt: today('11:48'), planId: 'plan-13' }),
  appt('p-popova', 'd-belov', 'r1', today('16:00'), 60, 'Коронка 16, примерка', ['s-crown-try'], 'booked'),
  appt('p-fedorov', 'd-belov', 'r1', today('17:15'), 45, 'Консультация ортопеда', ['s-consult-ortho'], 'confirmed', { confirmedAt: at('2027-02-07', '17:20') }),
  appt('p-egorova', 'd-belov', 'r1', today('18:30'), 90, 'Препарирование 14–15', ['s-prep'], 'booked'),
  appt('p-titov', 'd-belov', 'r1', today('20:30'), 45, 'Снятие слепков', ['s-impr'], 'booked'),
  // Сегодня, кабинет 2
  appt('p-grigoriev', 'd-zhukova', 'r2', today('09:00'), 60, 'Профгигиена', ['s-hyg'], 'completed', { closedAt: today('10:02') }),
  appt('p-andreeva', 'd-zhukova', 'r2', today('10:15'), 90, 'Удаление 38', ['s-extract-hard'], 'completed', { closedAt: today('11:48') }),
  appt('p-orlov', 'd-zhukova', 'r2', today('11:45'), 15, 'Снятие швов', ['s-sutures'], 'no_show'),
  appt('p-pavlov', 'd-zhukova', 'r2', today('12:00'), 30, 'Контрольный осмотр', ['s-control'], 'in_chair', { arrivedAt: today('11:50'), startedAt: today('11:54') }),
  appt('p-nikitina', 'd-zhukova', 'r2', today('12:30'), 30, 'Консультация · первый визит', ['s-consult-surg'], 'confirmed', { firstVisit: true, source: 'Сайт', confirmedAt: at('2027-02-07', '19:40') }),
  appt('p-krylova', 'd-zhukova', 'r2', today('13:15'), 105, 'Имплантация 36', ['s-implant'], 'confirmed', { confirmedAt: at('2027-02-07', '13:31') }),
  appt('p-zaitsev', 'd-novikov', 'r2', today('16:00'), 60, 'Профгигиена', ['s-hyg'], 'booked'),
  appt('p-medvedeva', 'd-novikov', 'r2', today('17:30'), 45, 'Пломба 37', ['s-caries'], 'booked'),
  appt('p-borisov', 'd-novikov', 'r2', today('19:00'), 60, 'Эндо 15', ['s-endo1'], 'confirmed', { confirmedAt: at('2027-02-07', '19:12') }),
  // Январский визит Ковалёва, за который остался долг
  { ...appt('p-kovalev', 'd-orlova', 'r1', at('2027-01-28', '13:15'), 45, 'Лечение кариеса 15', ['s-caries'], 'completed', { closedAt: at('2027-01-28', '14:00') }), id: 'a-hist-kovalev' },
  // Будущие
  appt('p-smirnova', 'd-orlova', 'r1', at('2027-02-22', '11:00'), 45, 'Восстановление 46', ['s-restore'], 'booked', { planId: 'plan-12' }),
];

let rsSeq = 0;
const rendered = (
  appointmentId: string,
  patientId: string,
  serviceId: string,
  tooth: string | undefined,
  priceRub: number,
  paidRub: number,
  renderedAt: string,
  sourceNote: string,
  extra: Partial<RenderedService> = {},
): RenderedService => ({
  id: `rs${++rsSeq}`,
  appointmentId,
  patientId,
  serviceId,
  name: services.find((s) => s.id === serviceId)!.name,
  includes: services.find((s) => s.id === serviceId)!.includes?.slice(),
  tooth,
  qty: 1,
  priceKop: rub(priceRub),
  paidKop: rub(paidRub),
  source: sourceNote.startsWith('Из плана') ? 'plan' : 'pricelist',
  sourceNote,
  renderedAt,
  ...extra,
});

const byPatientDate = (pid: string, date: string) =>
  appointments.find((a) => a.patientId === pid && a.start.startsWith(date))!.id;

export const renderedServices: RenderedService[] = [
  rendered(byPatientDate('p-smirnova', '2027-02-03'), 'p-smirnova', 's-consult', undefined, 0, 0, at('2027-02-03', '12:35'), 'В рамках плана, бесплатно'),
  rendered(byPatientDate('p-smirnova', '2027-02-05'), 'p-smirnova', 's-endo1', '46', 7400, 5000, at('2027-02-05', '12:05'), 'Из плана № 12, цена плана от 03.02', { creditedAt: at('2027-02-05', '12:10') }),
  rendered(byPatientDate('p-smirnova', DEMO_TODAY), 'p-smirnova', 's-endo2', '46', 7900, 0, today('11:52'), 'Из плана № 12, цена плана от 03.02'),
  rendered(byPatientDate('p-smirnova', DEMO_TODAY), 'p-smirnova', 's-anest', undefined, 1600, 0, today('11:52'), 'Вне плана, по прейскуранту; пациент согласился в 11:10 (отметил врач)'),
  rendered(byPatientDate('p-kuznetsov', DEMO_TODAY), 'p-kuznetsov', 'k-05', '36', 5500, 5500, today('09:44'), 'По прейскуранту'),
  rendered(byPatientDate('p-morozova', DEMO_TODAY), 'p-morozova', 's-caries', '24', 5500, 5500, today('10:47'), 'По прейскуранту'),
  rendered(byPatientDate('p-morozova', DEMO_TODAY), 'p-morozova', 's-caries', '25', 5500, 5500, today('10:47'), 'По прейскуранту'),
  rendered(byPatientDate('p-grigoriev', DEMO_TODAY), 'p-grigoriev', 's-hyg', undefined, 6000, 6000, today('10:02'), 'По прейскуранту'),
  rendered(byPatientDate('p-andreeva', DEMO_TODAY), 'p-andreeva', 's-extract-hard', '38', 10800, 0, today('11:48'), 'По прейскуранту'),
  rendered(byPatientDate('p-andreeva', DEMO_TODAY), 'p-andreeva', 's-anest', undefined, 1600, 0, today('11:48'), 'По прейскуранту'),
  // Долг Ковалёва за январь
  rendered('a-hist-kovalev', 'p-kovalev', 's-caries', '15', 5500, 4300, at('2027-01-28', '14:00'), 'По прейскуранту', { creditedAt: at('2027-01-28', '14:10') }),
];
renderedServices.find((r) => r.serviceId === 's-endo1' && r.patientId === 'p-smirnova')!.planItemId = 'pi-1';
renderedServices.find((r) => r.serviceId === 's-endo2' && r.patientId === 'p-smirnova')!.planItemId = 'pi-2';

export const receipts: Receipt[] = [
  {
    id: 'rc-kovalev',
    number: '0021',
    createdAt: at('2027-01-28', '14:10'),
    patientId: 'p-kovalev',
    lines: [{ name: 'Лечение кариеса, пломба', amountKop: rub(5500), paidKop: rub(4300), attribute: 'Частичный расчёт и кредит' }],
    tenders: [{ method: 'card', amountKop: rub(4300) }],
    status: 'done',
  },
  {
    id: 'rc-42',
    number: '0042',
    createdAt: at('2027-02-05', '12:10'),
    patientId: 'p-smirnova',
    lines: [{ name: 'Эндодонтическое лечение, 1-е посещение', amountKop: rub(7400), paidKop: rub(5000), attribute: 'Частичный расчёт и кредит' }],
    tenders: [{ method: 'card', amountKop: rub(5000) }],
    status: 'done',
  },
  // Чеки сегодняшних визитов, которые в renderedServices уже оплачены: без них финансы не сойдутся с кассой.
  {
    id: 'rc-43',
    number: '0043',
    createdAt: today('09:50'),
    patientId: 'p-kuznetsov',
    lines: [{ name: services.find((s) => s.id === 'k-05')!.name, amountKop: rub(5500), paidKop: rub(5500), attribute: 'Полный расчёт' }],
    tenders: [{ method: 'cash', amountKop: rub(5500) }],
    status: 'done',
  },
  {
    id: 'rc-44',
    number: '0044',
    createdAt: today('10:10'),
    patientId: 'p-grigoriev',
    lines: [{ name: services.find((s) => s.id === 's-hyg')!.name, amountKop: rub(6000), paidKop: rub(6000), attribute: 'Полный расчёт' }],
    tenders: [{ method: 'card', amountKop: rub(6000) }],
    status: 'done',
  },
  {
    id: 'rc-45',
    number: '0045',
    createdAt: today('10:55'),
    patientId: 'p-morozova',
    lines: [{ name: services.find((s) => s.id === 's-caries')!.name, amountKop: rub(11000), paidKop: rub(11000), attribute: 'Полный расчёт' }],
    tenders: [
      { method: 'card', amountKop: rub(8000) },
      { method: 'cash', amountKop: rub(3000) },
    ],
    status: 'done',
  },
];

export const plans: TreatmentPlan[] = [
  {
    id: 'plan-12',
    number: 12,
    title: 'Лечение и протезирование 46',
    patientId: 'p-smirnova',
    doctorId: 'd-orlova',
    createdAt: at('2027-02-03', '12:20'),
    agreedAt: at('2027-02-03', '12:30'),
    status: 'in_progress',
    stages: ['Этап 1. Терапия', 'Этап 2. Ортопедия'],
    items: [
      { id: 'pi-1', stage: 'Этап 1. Терапия', tooth: '46', serviceId: 's-endo1', name: 'Эндодонтическое лечение, 1-е посещение', idsKind: 'endo', consultation: false, priceKop: rub(7400), state: 'done', doneAt: at('2027-02-05', '12:05'), paidKop: 0 },
      { id: 'pi-2', stage: 'Этап 1. Терапия', tooth: '46', serviceId: 's-endo2', name: 'Эндодонтическое лечение, 2-е посещение', idsKind: 'endo', consultation: false, priceKop: rub(7900), state: 'done', doneAt: today('11:52'), paidKop: 0 },
      { id: 'pi-3', stage: 'Этап 1. Терапия', tooth: '46', serviceId: 's-restore', name: 'Восстановление коронковой части', idsKind: 'therapy', consultation: false, priceKop: rub(6200), state: 'planned', paidKop: 0 },
      planItemOf('pi-4', 'Этап 1. Терапия', '26', 'k-05'),
      planItemOf('pi-5', 'Этап 2. Ортопедия', '46', 'k-20'),
    ],
    version: 2,
    signed: [], // подписанные сметы собирает mockApi из этих же позиций
  },
  {
    id: 'plan-13',
    number: 13,
    title: 'Лечение 26',
    patientId: 'p-sokolov',
    doctorId: 'd-orlova',
    createdAt: at('2027-01-28', '10:40'),
    agreedAt: at('2027-01-28', '10:55'),
    status: 'agreed',
    stages: ['Этап 1. Эндодонтия', 'Этап 2. Восстановление'],
    items: [
      { id: 'pi-13-1', stage: 'Этап 1. Эндодонтия', tooth: '26', serviceId: 's-endo1', name: 'Эндодонтическое лечение, 1-е посещение', idsKind: 'endo', consultation: false, priceKop: rub(7400), state: 'planned', paidKop: 0 },
      { id: 'pi-13-2', stage: 'Этап 1. Эндодонтия', tooth: '26', serviceId: 's-endo2', name: 'Эндодонтическое лечение, 2-е посещение', idsKind: 'endo', consultation: false, priceKop: rub(7900), state: 'planned', paidKop: 0 },
      { id: 'pi-13-3', stage: 'Этап 2. Восстановление', tooth: '26', serviceId: 's-restore', name: 'Восстановление коронковой части', idsKind: 'therapy', consultation: false, priceKop: rub(6200), state: 'planned', paidKop: 0 },
    ],
    version: 2,
    signed: [],
  },
  {
    id: 'plan-14',
    number: 14,
    title: 'Протезирование 16',
    patientId: 'p-sokolov',
    doctorId: 'd-belov',
    createdAt: at('2027-02-01', '17:30'),
    status: 'draft',
    stages: ['Этап 1. Ортопедия'],
    items: [planItemOf('pi-14-1', 'Этап 1. Ортопедия', '16', 'k-20')],
    version: 1,
    signed: [],
  },
];

const chartBase = { 16: 'Cr', 18: 'O', 24: 'P', 25: 'P', 36: 'I', 37: 'P', 38: 'U', 48: 'O', 14: 'R' } as const;
export const charts: DentalChart[] = [
  { id: 'ch-1', patientId: 'p-smirnova', appointmentId: byPatientDate('p-smirnova', '2027-02-03'), takenAt: at('2027-02-03', '12:30'), teeth: { ...chartBase, 46: 'C' } },
  { id: 'ch-2', patientId: 'p-smirnova', appointmentId: byPatientDate('p-smirnova', '2027-02-05'), takenAt: at('2027-02-05', '12:00'), teeth: { ...chartBase, 46: 'Pt' } },
  { id: 'ch-3', patientId: 'p-smirnova', appointmentId: byPatientDate('p-smirnova', DEMO_TODAY), takenAt: today('11:50'), teeth: { ...chartBase, 46: 'Pt', 26: 'C' } },
];

const dx = (code: string, name: string, tooth?: string): Diagnosis => ({ code, name, tooth });
export const encounters: Encounter[] = [
  {
    appointmentId: byPatientDate('p-smirnova', DEMO_TODAY),
    complaints: 'Ноющая боль в 46 при накусывании, стихла после 1-го этапа',
    anamnesis: '05.02 начато эндодонтическое лечение 46',
    objective: 'Временная пломба 46 сохранена, перкуссия слабоположительная',
    treatment: 'Анестезия: артикаин (аллергия на лидокаин учтена). Снята временная пломба, каналы промыты, обтурированы.',
    recommendations: 'Не принимать пищу 2 часа. Записаться на восстановление 46.',
    diagnoses: [dx('K04.0', 'Пульпит', '46')],
    recallWeeks: 2,
    versions: 1,
  },
];

export const icd10: Diagnosis[] = [
  dx('K02.0', 'Кариес эмали'),
  dx('K02.1', 'Кариес дентина'),
  dx('K02.2', 'Кариес цемента'),
  dx('K03.6', 'Отложения на зубах'),
  dx('K04.0', 'Пульпит'),
  dx('K04.4', 'Острый апикальный периодонтит'),
  dx('K04.5', 'Хронический апикальный периодонтит'),
  dx('K05.1', 'Хронический гингивит'),
  dx('K05.3', 'Хронический пародонтит'),
  dx('K07.3', 'Аномалии положения зубов'),
  dx('K08.1', 'Потеря зубов вследствие несчастного случая, удаления или болезни'),
  dx('Z01.2', 'Стоматологическое обследование'),
];

export const diarySnippets: { title: string; field: keyof Pick<Encounter, 'complaints' | 'objective' | 'treatment' | 'recommendations'>; text: string }[] = [
  { title: 'Осмотр без жалоб', field: 'complaints', text: 'Жалоб нет. Профилактический осмотр.' },
  { title: 'Кариес: объективно', field: 'objective', text: 'Кариозная полость в пределах дентина, зондирование болезненно по эмалево-дентинной границе, перкуссия безболезненна.' },
  { title: 'Пломба: лечение', field: 'treatment', text: 'Анестезия. Препарирование, медикаментозная обработка, адгезивная система, пломба из светоотверждаемого композита. Шлифовка, полировка.' },
  { title: 'После удаления', field: 'recommendations', text: 'Не есть 2 часа, не полоскать 24 часа, не греть, при кровотечении прижать тампон на 20 минут.' },
];

export const discountPresets: DiscountPreset[] = [
  { id: 'repeat', name: 'Повторный пациент', percent: 5, active: true },
  { id: 'staff', name: 'Сотрудник клиники', percent: 15, maxKop: rub(3000), active: true },
];

export const clinicStatus: ClinicStatus = {
  cashShift: { open: true, number: 4, openedAt: today('08:52'), cashier: 'администратор', expired: false },
  fiscalOnline: true,
  gatewayOnline: true,
};

export const recalls: RecallTask[] = [
  { id: 'rc1', patientId: 'p-ershov', patientName: 'Ершов И. С.', patientPhone: '', reason: 'Врач назначил контроль через 2 недели, не записан', dueDate: '2027-02-06', attempts: [] },
];

export const reminderSettings: ReminderSettings = {
  rules: [
    {
      code: 'visit_24h',
      name: 'Напоминание о визите',
      hint: 'Ответ меняет статус на «Подтвердил» или создаёт запрос на отмену',
      unit: 'за, часов',
      value: 24,
      enabled: true,
      template: '{имя}, напоминаем о визите {дата} в {время} к врачу {врач}. Адрес: {адрес}. Ответьте: 1 — приду, 2 — отменить.',
    },
    { code: 'visit_2h', name: 'Напоминание в день визита', hint: 'Без запроса подтверждения', unit: 'за, часов', value: 2, enabled: true, template: '{имя}, ждём вас сегодня в {время}. Адрес: {адрес}.' },
    {
      code: 'recall',
      name: 'Повторный визит',
      hint: 'Если врач назначил срок, а пациент не записался',
      unit: 'через, дней после срока',
      value: 1,
      enabled: true,
      template: '{имя}, врач {врач} рекомендовал повторный визит. Запишитесь по телефону клиники.',
    },
  ],
  quietFrom: '22:00',
  quietTo: '09:00',
  smsProvider: '[ПРОВАЙДЕР]',
  cancelRequestEscalationMin: 120,
};

export const notificationLog: NotificationLogEntry[] = [
  { id: 'n1', at: at('2027-02-07', '11:00'), patientName: 'Смирнова Е.', kind: 'За 24 часа', channel: 'telegram', status: 'confirmed' },
  { id: 'n2', at: at('2027-02-07', '12:30'), patientName: 'Волкова Н.', kind: 'За 24 часа', channel: 'sms', status: 'cancel_request' },
  { id: 'n3', at: at('2027-02-07', '13:45'), patientName: 'Соколов Г.', kind: 'За 24 часа', channel: 'sms', status: 'delivered' },
  { id: 'n4', at: at('2027-02-07', '16:00'), patientName: 'Попова Л.', kind: 'За 24 часа', channel: 'sms', status: 'failed' },
  { id: 'n5', at: at('2027-02-07', '17:30'), patientName: 'Медведева С.', kind: 'За 24 часа', channel: null, status: 'opted_out' },
];

export const clinicAddress = '[АДРЕС КЛИНИКИ]';
export const clinicPhone = '[ТЕЛЕФОН КЛИНИКИ]';
