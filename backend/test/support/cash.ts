import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Client, TestClinic, TestPerson } from './app';

export type Staff = Client & { person: TestPerson };

/** Клиника с услугами и закрытыми приёмами. Приём закрывается через API, как в жизни; пациенты вымышлены. */
export class CashDesk {
  admin!: Staff;
  manager!: Staff;
  doctor!: Staff;
  endo!: string;
  anest!: string;
  roomId!: string;
  private n = 0;
  constructor(private readonly clinic: TestClinic) {}

  async prepare(atolUrl?: string): Promise<void> {
    const { clinic } = this;
    this.admin = await clinic.as('admin', 'Иванова');
    this.manager = await clinic.as('manager', 'Громова');
    this.doctor = await clinic.as('doctor', 'Орлова');
    const { today } = await clinic.db.selectNoFrom(sql<string>`(now() AT TIME ZONE 'Europe/Moscow')::date`.as('today')).executeTakeFirstOrThrow();
    const categoryId = (await this.manager.post('/service-categories', { name: 'Терапия', direction: 'therapy' })).body.id;
    const service = async (code: string, name: string, priceKop: number) => {
      const { id } = (await this.manager.post('/services', { code, name, categoryId, durationMin: 60, idsKind: 'therapy', consultation: false, includes: [] })).body;
      await this.manager.post(`/services/${id}/prices`, { priceKop, from: today });
      await this.manager.post('/services/activate', { ids: [id] });
      return id as string;
    };
    this.endo = await service('Т-1', 'Лечение каналов', 790_000);
    this.anest = await service('Т-2', 'Анестезия', 160_000);
    await clinic.db.insertInto('icd10').values({ code: 'K04.0', title: 'Пульпит' }).execute();
    this.roomId = await this.room('Кабинет Т');
    await this.register(this.roomId, atolUrl);
  }

  room = async (name: string): Promise<string> => (await this.clinic.db.insertInto('room').values({ clinic_id: this.clinic.clinicId, code: name, name }).returning('id').executeTakeFirstOrThrow()).id;
  register = (roomId: string, atolUrl?: string) => this.clinic.db.insertInto('cash_register').values({ clinic_id: this.clinic.clinicId, room_id: roomId, atol_url: atolUrl }).execute();

  async patient(): Promise<string> {
    const n = ++this.n;
    const { id } = (await this.admin.post('/patients', { lastName: `Тестов${n}`, firstName: 'Олег', phone: `+7 911 100-${String(n).padStart(4, '0')}`, birthDate: '1990-05-05' })).body;
    for (const kind of ['contract', 'pd_consent', 'ids_therapy']) await (kind.startsWith('ids_') ? this.doctor : this.admin).post(`/patients/${id}/documents`, { kind, action: 'sign' });
    return id;
  }

  /** Закрытый приём на 9 500 ₽: каналы 7 900 и анестезия 1 600. */
  async closedVisit(patientId: string, services = [this.endo, this.anest], roomId = this.roomId): Promise<string> {
    const start = new Date(Date.UTC(2027, 0, 1) + ++this.n * 3_600_000);
    const { id } = await this.clinic.db
      .insertInto('appointment')
      .values({ clinic_id: this.clinic.clinicId, patient_id: patientId, doctor_id: this.doctor.person.employeeId, room_id: roomId, status: 'arrived', period: sql<string>`tstzrange(${start}, ${new Date(start.getTime() + 1_800_000)})` })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.clinic.db.insertInto('appointment_service').values(services.map((service_id, position) => ({ appointment_id: id, service_id, position }))).execute();
    const { planId } = (await this.doctor.post(`/appointments/${id}/start`, { newPlan: { title: 'Лечение 36' } })).body;
    const plan = (await this.doctor.get(`/plans/${planId}`)).body;
    await this.doctor.post(`/plans/${planId}/agree`, { version: plan.version });
    const items = plan.items as { id: string; serviceId: string }[];
    const r = await this.doctor.post(`/encounters/${id}/close`, {
      complaints: '', anamnesis: '', objective: '', treatment: 'Лечение', recommendations: '', diagnoses: [{ code: 'K04.0', tooth: '36' }], recallWeeks: null,
      services: items.map((i) => ({ serviceId: i.serviceId, planItemId: i.id })),
    });
    if (r.status >= 300) throw new Error(`приём не закрыт: ${JSON.stringify(r.body)}`);
    return id;
  }

  context = async (id: string) => (await this.admin.get(`/appointments/${id}/payment`)).body;
  due = async (id: string): Promise<number> => (await this.context(id)).lines.reduce((s: number, l: { dueKop: number }) => s + l.dueKop, 0);
  pay = async (appointmentId: string, tenders: { kind: string; amountKop: number }[], p: { key?: string; body?: object; client?: Client } = {}) =>
    (p.client ?? this.admin).send('POST', '/payments', { appointmentId, tenders, expectedDueKop: await this.due(appointmentId), ...p.body }, { 'idempotency-key': p.key ?? randomUUID() });
  advance = (patientId: string, amountKop: number, expectedAdvanceKop = 0, key: string = randomUUID()) =>
    this.admin.send('POST', '/payments/advance', { patientId, tenders: [{ kind: 'cash', amountKop }], expectedAdvanceKop }, { 'idempotency-key': key });
  refund = (body: object, key: string = randomUUID(), client: Client = this.manager) => client.send('POST', '/refunds', { reason: 'Не подошло', ...body }, { 'idempotency-key': key });
  refundable = async (patientId: string) => (await this.manager.get(`/patients/${patientId}/refundable`)).body;
  /** Долг и аванс, как в карточке. */
  money = async (patientId: string) => {
    const { debtKop, advanceKop } = (await this.admin.get(`/patients/${patientId}`)).body;
    return { debtKop, advanceKop };
  };

  /** Журнал проводок сходится с операциями: баланс равен неоплаченному минус аванс. */
  async ledgerGap(patientId: string): Promise<number> {
    const { rows } = await sql<{ gap: number }>`
      SELECT coalesce((SELECT balance_kop FROM patient_balance WHERE patient_id = ${patientId}), 0)::bigint
           - (SELECT coalesce(sum(total_kop - rendered_paid(id)), 0)::bigint FROM rendered_service WHERE patient_id = ${patientId})
           + patient_advance(${patientId}) AS gap`.execute(this.clinic.db);
    return rows[0]!.gap;
  }
}
