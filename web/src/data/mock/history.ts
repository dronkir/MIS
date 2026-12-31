/**
 * Демо-история: визиты, начисления, чеки и кассовые смены за три недели до «сегодня».
 * Нужна отчётам: на нескольких визитах не видно ни загрузки, ни динамики. Генератор детерминированный,
 * цифры одинаковы при каждом запуске. Все люди вымышлены.
 */
import { formWith } from '../../domain/healthForm';
import { addDays, addMinutes, clinicIso, clinicParts, overlaps, weekdayMon0 } from '../../domain/time';
import { KIOSK_REGISTER, KIOSK_REGISTER_NAME, type Appointment, type CashShift, type Patient, type PaymentMethod, type Receipt, type RenderedService } from '../../domain/types';
import type { DiscountEntry, MockReceipt } from './billingMock';
import { appointments, buildShifts, clinicStatus, DEMO_TODAY, receipts, rooms, services } from './fixtures';

const HISTORY_START = addDays(DEMO_TODAY, -21);

let seed = 20270208;
const rnd = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
const pick = <T>(list: T[]): T => list[Math.floor(rnd() * list.length)];
/** Выбор по весам: [[значение, вес], …]. */
const weighted = <T>(list: [T, number][]): T => {
  let x = rnd() * list.reduce((n, [, w]) => n + w, 0);
  for (const [v, w] of list) if ((x -= w) < 0) return v;
  return list[0][0];
};

const MEN = ['Абрамов', 'Беляев', 'Власов', 'Гусев', 'Давыдов', 'Ефимов', 'Жданов', 'Зуев', 'Игнатов', 'Карпов', 'Ларин', 'Макаров', 'Назаров', 'Осипов', 'Панов', 'Рябов', 'Савин', 'Тарасов', 'Ушаков', 'Филатов'];
const MEN_NAMES = ['Антон', 'Борис', 'Вадим', 'Денис', 'Иван', 'Олег', 'Степан'];
const WOMEN_NAMES = ['Вера', 'Галина', 'Елена', 'Инна', 'Марина', 'Оксана', 'Юлия'];

const newPatient = (n: number, date: string, source: string): Patient => {
  const man = n % 2 === 0;
  const visitAt = clinicIso(date, 9 * 60);
  const sign = { signedAt: visitAt, scanAttached: true };
  return {
    id: `p-h${n}`,
    lastName: MEN[n % MEN.length] + (man ? '' : 'а'),
    firstName: man ? MEN_NAMES[n % MEN_NAMES.length] : WOMEN_NAMES[n % WOMEN_NAMES.length],
    middleName: man ? 'Петрович' : 'Петровна',
    sex: man ? 'М' : 'Ж',
    birthDate: `${1955 + ((n * 7) % 48)}-0${1 + (n % 9)}-1${n % 10}`,
    phone: `+7 900 001-${String(Math.floor(n / 100)).padStart(2, '0')}-${String(n % 100).padStart(2, '0')}`,
    cardNo: String(1000 + n).padStart(6, '0'),
    source,
    createdAt: visitAt,
    markers: n % 17 === 0 ? ['no_calls'] : [],
    complaints: [],
    medicalAlerts: [],
    doctorAlerts: [],
    healthForm: formWith({}, { filledAt: visitAt, source: 'doctor', filledBy: 'врач' }),
    reminderChannel: 'sms',
    documents: [
      { kind: 'contract', ...sign },
      { kind: 'pd_consent', ...sign },
      { kind: 'reminders_consent', ...sign },
      { kind: 'ids_therapy', ...sign, signedBy: 'врач' },
    ],
    advanceKop: n % 23 === 5 ? 1_000_000 : 0,
  };
};

const SERVICES: Record<string, { first: string; next: [string, number][] }> = {
  'd-orlova': { first: 'k-01', next: [['k-05', 6], ['k-04', 3], ['k-10', 3], ['k-08', 2], ['k-07', 3]] },
  'd-belov': { first: 'k-03', next: [['k-20', 3], ['k-21', 3], ['k-23', 2], ['k-31', 1]] },
  'd-zhukova': { first: 'k-02', next: [['k-14', 5], ['k-16', 2], ['k-15', 1], ['k-07', 2]] },
  'd-novikov': { first: 'k-02', next: [['k-18', 2], ['k-14', 3], ['k-19', 1], ['k-07', 2]] },
};

type Offer = { percent: number; entry: Pick<DiscountEntry, 'name' | 'approvedBy' | 'reason'> };
const REPEAT: Offer = { percent: 5, entry: { name: 'Повторный пациент' } };
const ONE_OFF: Offer = { percent: 10, entry: { name: 'Разовая скидка', approvedBy: 'Управляющий', reason: 'пациент ждал приёма 40 минут' } };

/** Отметки «Начать» и «Завершить приём». Без rnd(), чтобы не сдвинуть остальную историю. */
const PACE = [0.8, 0.95, 1, 0.9, 1.15, 0.85, 1, 0.95, 1.3, 0.9, 1];
function timing(n: number, start: string, planMin: number) {
  // Изредка врач забывает нажать кнопку: такой приём в тайминг не входит.
  const startedAt = addMinutes(start, n % 4);
  const closedAt = addMinutes(startedAt, Math.round(planMin * PACE[n % PACE.length]));
  return n % 29 === 7 ? { closedAt } : { startedAt, closedAt };
}

function build() {
  let repeatVisits = 0;
  const patients: Patient[] = [];
  const visits: Appointment[] = [];
  const rendered: RenderedService[] = [];
  const paid: Omit<Receipt, 'number'>[] = [];
  const discounts: DiscountEntry[] = [];
  /** Где пробит чек: касса кабинета, где был приём, или киоск. */
  const registerOf = new Map<string, string>();
  const shifts = buildShifts().shifts.filter((s) => s.start < DEMO_TODAY && s.start >= HISTORY_START);

  for (const shift of shifts) {
    const { date } = clinicParts(shift.start);
    let start = shift.start;
    while (start < shift.end) {
      // Пустое окно в расписании.
      if (rnd() < 0.3) {
        start = addMinutes(start, 45);
        continue;
      }
      // Повторный визит — не в день первого и не второй раз за день.
      const known = patients.filter((p) => p.createdAt < clinicIso(date, 0) && !visits.some((v) => v.patientId === p.id && v.start.startsWith(date)));
      const first = known.length < 8 || rnd() < 0.35;
      const set = SERVICES[shift.doctorId];
      const serviceId = first ? set.first : weighted(set.next);
      const service = services.find((s) => s.id === serviceId)!;
      const end = addMinutes(start, service.durationMin);
      const busy = appointments.some((a) => a.roomId === shift.roomId && overlaps(a.start, a.end, start, end));
      if (end > shift.end || busy) {
        start = addMinutes(start, 15);
        continue;
      }
      const source = weighted([['Звонок', 6], ['Сайт', 3], ['Мобильное приложение', 1], ['Лично', 2]] as [string, number][]);
      if (first) patients.push(newPatient(patients.length + 1, date, source));
      const patient = first ? patients[patients.length - 1] : pick(known);
      const status = weighted([['completed', 85], ['no_show', 6], ['cancelled', 9]] as [Appointment['status'], number][]);
      const id = `ah-${visits.length + 1}`;
      visits.push({
        id,
        patientId: patient.id,
        doctorId: shift.doctorId,
        roomId: shift.roomId,
        start,
        end,
        status,
        title: service.name,
        serviceIds: [service.id],
        source,
        // Звонки принимает оператор: от этого зависит его доплата за первичных пациентов.
        createdBy: source === 'Звонок' ? 'Мельникова Д. И.' : undefined,
        firstVisit: first,
        version: 1,
        ...(status === 'completed' && timing(visits.length, start, service.durationMin)),
        cancelReason: status === 'cancelled' ? weighted([['Просьба пациента', 5], ['Болезнь пациента', 4], ['Болезнь врача', 1], ['Ошибка записи', 1]] as [string, number][]) : undefined,
        reschedules:
          rnd() < 0.08
            ? [{ at: addMinutes(start, -2880), fromStart: addMinutes(start, -1440), toStart: start, reason: weighted([['Просьба пациента', 4], ['Изменение графика клиники', 1]] as [string, number][]) }]
            : undefined,
      });
      if (status === 'completed') {
        const debt = !first && service.priceKop > 500_000 && rnd() < 0.05;
        // Скидки — каждому девятому и каждому двадцать первому платному повторному визиту, без генератора: цифры истории от них не сдвигаются.
        const turn = first || debt ? 0 : ++repeatVisits;
        const offer = turn > 0 && turn % 21 === 0 ? ONE_OFF : turn > 0 && turn % 9 === 0 ? REPEAT : undefined;
        const discountKop = offer && (service.priceKop * offer.percent) / 100;
        const amountKop = service.priceKop - (discountKop ?? 0);
        const paidKop = debt ? Math.round(service.priceKop / 200_000) * 100_000 : amountKop;
        const at = addMinutes(end, 5);
        rendered.push({
          id: `rsh-${rendered.length + 1}`,
          appointmentId: id,
          patientId: patient.id,
          serviceId: service.id,
          name: service.name,
          qty: 1,
          priceKop: service.priceKop,
          paidKop,
          source: 'pricelist',
          sourceNote: 'По прейскуранту',
          renderedAt: end,
          creditedAt: debt ? at : undefined,
          discountKop,
        });
        if (offer && discountKop) discounts.push({ renderedServiceId: `rsh-${rendered.length}`, amountKop: discountKop, by: 'Иванова А.', ...offer.entry });
        const method = weighted([['card', 8], ['cash', 3]] as [PaymentMethod, number][]);
        const receiptId = `rch-${paid.length + 1}`;
        // Каждый пятый чек по карте пробит в киоске. Долг там не оформляют.
        registerOf.set(receiptId, method === 'card' && !debt && paid.length % 5 === 0 ? KIOSK_REGISTER : shift.roomId);
        paid.push({
          id: receiptId,
          createdAt: at,
          patientId: patient.id,
          lines: [{ name: service.name, amountKop, paidKop, attribute: debt ? 'Частичный расчёт и кредит' : 'Полный расчёт' }],
          tenders: [{ method, amountKop: paidKop }],
          status: 'done',
        });
      }
      start = end;
    }
  }
  return { patients, appointments: visits, rendered, receipts: paid, discounts, registerOf };
}

const built = build();
/** В одной смене последний чек не дошёл до ККТ: на нём видно, как отчёт объясняет расхождение с Z-отчётом. */
const FAILED_DAY = addDays(DEMO_TODAY, -4);
const failed = built.receipts.filter((r) => r.createdAt.startsWith(FAILED_DAY)).at(-1);
if (failed) failed.status = 'needs_correction';

export const history = { patients: built.patients, appointments: built.appointments, rendered: built.rendered, discounts: built.discounts };

const workdays: string[] = [];
for (let d = HISTORY_START; d < DEMO_TODAY; d = addDays(d, 1)) if (weekdayMon0(d) !== 6) workdays.push(d);

const inOrder = [...receipts, ...built.receipts].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const MAIN_REGISTER = rooms[0]!.id;
const registerOf = (id: string) => built.registerOf.get(id) ?? MAIN_REGISTER;

/** У каждой кассы своя смена на каждый рабочий день, номера сквозные по клинике. Киоск открывает смену, только если в нём платили. */
export const cashShifts: CashShift[] = [];
for (const date of workdays) {
  const taken = inOrder.filter((r) => r.createdAt.startsWith(date));
  for (const { id, name } of [...rooms, { id: KIOSK_REGISTER, name: KIOSK_REGISTER_NAME }]) {
    const own = taken.filter((r) => registerOf(r.id) === id);
    const kiosk = id === KIOSK_REGISTER;
    if (kiosk && own.length === 0) continue;
    const zReport = { cash: 0, card: 0, sbp: 0 };
    for (const r of own) if (r.status === 'done') for (const t of r.tenders) zReport[t.method] += t.amountKop;
    cashShifts.push({
      number: cashShifts.length + 1,
      registerId: id,
      roomName: name,
      openedAt: kiosk ? own[0]!.createdAt : clinicIso(date, 8 * 60 + 50),
      closedAt: clinicIso(date, kiosk ? 23 * 60 : 22 * 60 + 15),
      cashier: kiosk ? 'Киоск' : 'Иванова А.',
      zReport,
    });
  }
}
/** Сегодня открыта смена первого кабинета, номер продолжает историю. */
const today = clinicStatus.cashShift!;
today.number = cashShifts.length + 1;
cashShifts.push({ number: today.number, registerId: MAIN_REGISTER, roomName: rooms[0]!.name, openedAt: today.openedAt, cashier: today.cashier });

const shiftOf = (r: Omit<Receipt, 'number'>) => cashShifts.find((s) => s.registerId === registerOf(r.id) && s.openedAt.slice(0, 10) === r.createdAt.slice(0, 10))!.number;

/** Все чеки по порядку времени; номера ККТ сквозные. */
export const allReceipts: MockReceipt[] = inOrder.map((r, i) => ({ ...r, number: String(i + 1).padStart(4, '0'), shift: shiftOf(r) }));
