/** Показатели врачей для отчёта и зарплаты. В бою это одно SQL-представление на оба раздела. */
import { amountOf } from '../../domain/appointment';
import { type DoctorKpi, doctorKpi, inTime, KPI_LABEL, type KpiMetric, type KpiVisit } from '../../domain/doctorKpi';
import type { Cell, Report, ReportColumn, ReportSection } from '../../domain/reports';
import { addDays, clinicParts, durationMin } from '../../domain/time';
import type { Appointment, Employee, Patient, RenderedService, Shift } from '../../domain/types';
import { DEMO_TODAY } from './fixtures';

interface Ctx {
  employees: () => Employee[];
  shifts: () => Shift[];
  data: () => { patients: Patient[]; appointments: Appointment[]; rendered: RenderedService[] };
}

/** Меньше этого числа первичных доля скачет от одного пациента. */
const FEW_PRIMARY = 10;
const dayOf = (iso: string) => clinicParts(iso).date;
const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);
const share = (a: number, b: number) => (b > 0 ? a / b : null);
const col = (label: string, kind: ReportColumn['kind'], bar?: boolean): ReportColumn => ({ label, kind, bar });

export function createDoctorKpiMock({ employees, shifts, data }: Ctx) {
  /** Сегодняшний день не закончился: часы смены уже есть, а выработки ещё нет. */
  const collect = (from: string, to: string) => {
    const last = to < DEMO_TODAY ? to : addDays(DEMO_TODAY, -1);
    const within = (iso: string) => dayOf(iso) >= from && dayOf(iso) <= last;
    const specialty = new Map(employees().map((e) => [e.id, e.specialty]));
    const amounts = new Map<string, number>();
    for (const r of data().rendered) amounts.set(r.appointmentId, (amounts.get(r.appointmentId) ?? 0) + amountOf(r));
    const visits = data()
      .appointments.filter((a) => a.status === 'completed' && within(a.start))
      .map(
        (a): KpiVisit => ({
          id: a.id,
          patientId: a.patientId,
          doctorId: a.doctorId,
          specialty: specialty.get(a.doctorId) ?? '',
          start: a.start,
          first: a.firstVisit,
          amountKop: amounts.get(a.id) ?? 0,
          planMin: durationMin(a.start, a.end),
          factMin: a.startedAt && a.closedAt ? durationMin(a.startedAt, a.closedAt) : undefined,
        }),
      );
    const of = (id: string) => doctorKpi(id, visits, sum(shifts().filter((s) => s.doctorId === id && within(s.start)), (s) => durationMin(s.start, s.end)));
    return { of, last };
  };

  function report(from: string, to: string, metric?: KpiMetric, doctorId?: string): Omit<Report, 'name' | 'period'> {
    const { of, last } = collect(from, to);
    const list = employees()
      .map((e) => ({ e, k: of(e.id) }))
      .filter(({ e, k }) => (doctorId ? e.id === doctorId : !e.dismissed || k.visits.length > 0));
    const doctor = (id: string) => employees().find((e) => e.id === id);
    const patients = new Map(data().patients.map((p) => [p.id, [p.lastName, p.firstName, p.middleName].filter(Boolean).join(' ')]));
    const patient = (id: string) => patients.get(id) ?? '—';
    const primary = list.flatMap(({ k }) => k.primary);
    const returned = primary.filter((p) => p.returned).length;
    const redirected = primary.filter((p) => p.redirected).length;
    const timed = list.flatMap(({ k }) => k.timed);
    const total = (f: (k: DoctorKpi) => number) => sum(list, ({ k }) => f(k));
    const all = {
      conversion: share(returned, primary.length),
      redirect: share(redirected, primary.length),
      timing: share(timed.filter(inTime).length, timed.length),
      pace: share(total((k) => k.factMin), total((k) => k.planMin)),
      check: share(total((k) => k.amountKop), total((k) => k.paidVisits)),
      hour: share(total((k) => k.amountKop) * 60, total((k) => k.workMin)),
    };
    const round = (n: number | null) => n && Math.round(n / 100) * 100;
    const table = (title: string, columns: ReportColumn[], row: (k: DoctorKpi, e: Employee) => Cell[], totals: Cell[]): ReportSection => ({
      title,
      columns: [col('Врач', 'text'), col('Специализация', 'text'), ...columns],
      rows: list.map(({ e, k }) => [e.shortName, e.specialty, ...row(k, e)]),
      total: [doctorId ? 'Итого' : 'Клиника', '', ...totals],
      empty: 'За этот период приёмов не было.',
    });
    const booked = (p: { visit: KpiVisit }) => data().appointments.some((a) => a.patientId === p.visit.patientId && a.doctorId === p.visit.doctorId && dayOf(a.start) > last && ['booked', 'confirmed'].includes(a.status));
    const waiting = (k: DoctorKpi) => k.primary.filter((p) => !p.returned && booked(p)).length;

    const build: Record<KpiMetric, () => { sections: ReportSection[]; notes: string[] }> = {
      conversion: () => ({
        sections: [
          table('Возврат первичных пациентов к своему врачу', [col('Первичных', 'int'), col('Вернулись на платный приём', 'int'), col('Конверсия', 'percent', true), col('Ещё записаны к нему', 'int')], (k) => [k.primary.length, k.primary.filter((p) => p.returned).length, k.values.conversion, waiting(k)], [primary.length, returned, all.conversion, total(waiting)]),
          {
            title: 'Первичные пациенты',
            columns: [col('Пациент', 'text'), col('Врач', 'text'), col('Первый приём', 'date'), col('Вернулся', 'date'), col('Сумма повторного приёма', 'money')],
            rows: primary.map((p): Cell[] => [patient(p.visit.patientId), doctor(p.visit.doctorId)?.shortName ?? '—', dayOf(p.visit.start), p.returned ? dayOf(p.returned.start) : null, p.returned?.amountKop ?? null]),
            empty: 'Первичных пациентов не было.',
          },
        ],
        notes: ['Первичный — первый в жизни визит в клинику состоялся у этого врача в выбранном периоде.', 'Вернулся — в том же периоде пришёл ещё раз к этому же врачу, и приём был платным. Бесплатный повторный приём и визит к другому врачу не считаются.', 'Пациент, который впервые пришёл в конце месяца, мог просто не успеть вернуться. Столбец «Ещё записаны» показывает таких пациентов.'],
      }),
      redirect: () => ({
        sections: [
          table('Переход первичных пациентов к другому специалисту', [col('Первичных', 'int'), col('Пришли к другому специалисту', 'int'), col('Индекс перенаправлений', 'percent', true)], (k) => [k.primary.length, k.primary.filter((p) => p.redirected).length, k.values.redirect], [primary.length, redirected, all.redirect]),
          {
            title: 'Кто к кому перешёл',
            columns: [col('Пациент', 'text'), col('От кого', 'text'), col('Первый приём', 'date'), col('К кому', 'text'), col('Специализация', 'text'), col('Дата приёма', 'date'), col('Сумма приёма', 'money')],
            rows: primary.filter((p) => p.redirected).map((p): Cell[] => [patient(p.visit.patientId), doctor(p.visit.doctorId)?.shortName ?? '—', dayOf(p.visit.start), doctor(p.redirected!.doctorId)?.shortName ?? '—', p.redirected!.specialty, dayOf(p.redirected!.start), p.redirected!.amountKop]),
            empty: 'Переходов к другим специалистам не было.',
          },
        ],
        notes: ['Считается первичный пациент врача, который в том же периоде пришёл на приём к врачу другой специализации. Визит к врачу той же специализации не считается.', 'Система видит только сам переход. Направил врач или пациент записался сам, она пока не различает.'],
      }),
      timing: () => {
        const over = timed.filter((v) => !inTime(v)).sort((a, b) => b.factMin! / b.planMin - a.factMin! / a.planMin);
        const services = new Map(data().appointments.map((a) => [a.id, a.title]));
        const blind = (k: DoctorKpi) => k.visits.length - k.timed.length;
        return {
          sections: [
            table('Время приёма к норме', [col('Приёмов', 'int'), col('Норма', 'minutes'), col('Факт', 'minutes'), col('Тайминг (норма 100 %)', 'percent'), col('Уложились в норму', 'percent', true), col('Без отметки времени', 'int')], (k) => [k.timed.length, k.planMin, k.factMin, k.pace, k.values.timing, blind(k)], [timed.length, total((k) => k.planMin), total((k) => k.factMin), all.pace, all.timing, total(blind)]),
            {
              title: 'Приёмы дольше нормы',
              columns: [col('День', 'date'), col('Врач', 'text'), col('Пациент', 'text'), col('Приём', 'text'), col('Норма', 'minutes'), col('Факт', 'minutes'), col('Тайминг', 'percent')],
              rows: over.map((v): Cell[] => [dayOf(v.start), doctor(v.doctorId)?.shortName ?? '—', patient(v.patientId), services.get(v.id) ?? '', v.planMin, v.factMin!, v.factMin! / v.planMin]),
              empty: 'Все приёмы уложились в норму.',
            },
          ],
          notes: ['Норма — время, на которое записан пациент. Факт — от кнопки «Начать приём» до «Завершить приём».', 'Тайминг: 100 % — ровно по записи, 80 % — быстрее, 120 % — дольше нормы.', '«Уложились в норму» — доля приёмов не дольше записи. Для зарплаты берётся эта цифра: в среднем тайминге быстрые приёмы прячут затянутые.'],
        };
      },
      check: () => ({
        sections: [table('Средний чек', [col('Платных приёмов', 'int'), col('Выработка', 'money'), col('Средний чек', 'money', true)], (k) => [k.paidVisits, k.amountKop, k.values.check], [total((k) => k.paidVisits), total((k) => k.amountKop), round(all.check)])],
        notes: ['Выработка — оказанные услуги по цене со скидкой. Бесплатные приёмы в средний чек не входят.'],
      }),
      hour: () => ({
        sections: [table('Средняя сумма сдачи в час', [col('Часы смен', 'minutes'), col('Выработка', 'money'), col('Сумма в час', 'money', true)], (k) => [k.workMin, k.amountKop, k.values.hour], [total((k) => k.workMin), total((k) => k.amountKop), round(all.hour)])],
        notes: ['Выработка делится на все часы смен по табелю, а не только на часы приёмов. Пустые окна снижают сумму в час, даже если запись не зависит от врача.'],
      }),
    };
    const few = list.filter(({ k }) => k.primary.length > 0 && k.primary.length < FEW_PRIMARY).map(({ e, k }) => `${e.shortName} (${k.primary.length})`);
    const summary = {
      sections: [
        table(
          'Все показатели',
          [col(KPI_LABEL.conversion, 'percent'), col(KPI_LABEL.redirect, 'percent'), col('Тайминг (норма 100 %)', 'percent'), col('Уложились в норму', 'percent'), col(KPI_LABEL.check, 'money'), col(KPI_LABEL.hour, 'money')],
          ({ values: v, pace }) => [v.conversion, v.redirect, pace, v.timing, v.check, v.hour],
          [all.conversion, all.redirect, all.pace, all.timing, round(all.check), round(all.hour)],
        ),
      ],
      notes: ['Как считается каждый показатель, написано на его вкладке.'],
    };
    const { sections, notes } = metric ? build[metric]() : summary;
    return {
      title: metric ? `Показатели врачей: ${KPI_LABEL[metric].toLowerCase()}` : 'Показатели врачей',
      kpis: [
        { label: KPI_LABEL.conversion, value: all.conversion, kind: 'percent' },
        { label: KPI_LABEL.redirect, value: all.redirect, kind: 'percent' },
        { label: 'Тайминг (норма 100 %)', value: all.pace, kind: 'percent', tone: all.pace !== null && all.pace > 1 ? 'warn' : undefined },
        { label: KPI_LABEL.check, value: round(all.check), kind: 'money' },
        { label: KPI_LABEL.hour, value: round(all.hour), kind: 'money' },
      ],
      sections,
      warning: few.length > 0 && (!metric || metric === 'conversion' || metric === 'redirect') ? `Мало первичных пациентов: ${few.join(', ')}. Один пациент сильно меняет конверсию и перенаправления.` : undefined,
      notes: [...notes, 'Сегодняшний день не учтён: он ещё не закончился.'],
    };
  }

  return { collect, report };
}
