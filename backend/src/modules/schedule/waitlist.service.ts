import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { clinicToday, dayText, shortNameOf, staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor, ClinicScope } from '../auth/actor';
import { PatientReader } from '../patients/patient-reader';
import { DirectoriesService } from '../pricelist/directories.service';
import { ShiftsService } from '../roster/shifts.service';
import { StaffService } from '../staff/staff.service';
import type { NewWaitlistEntryDto, WaitlistItemDto, WaitlistQueryDto, WaitlistTargetDto } from './schedule.dto';

/** Закрытые копятся годами: на экран отдаём последние. */
const CLOSED_LIMIT = 500;

/** Лист ожидания (РАС-09, КЦ-08). Сортировка и фильтры — на экране: весь лист помещается в один ответ. */
@Injectable()
export class WaitlistService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly patients: PatientReader,
    private readonly shifts: ShiftsService,
    private readonly staff: StaffService,
    private readonly directories: DirectoriesService,
  ) {}

  /** Открытые — по дате, на которую нужна запись, затем по дате добавления; закрытые после них, свежие сверху. */
  async list(actor: Actor, { scope = 'open', patientId }: WaitlistQueryDto): Promise<WaitlistItemDto[]> {
    const open = scope === 'closed' ? [] : await this.find(actor, { closed: false, patientId });
    const closed = scope === 'open' ? [] : await this.find(actor, { closed: true, patientId });
    return [...open, ...closed];
  }

  async add(actor: Actor, input: NewWaitlistEntryDto): Promise<WaitlistItemDto> {
    const id = await this.db.transaction().execute(async (trx) => {
      await this.shifts.hold(trx, actor.clinicId);
      await this.patients.row(trx, actor, input.patientId, true);
      const entryId = await this.insert(trx, actor, input.patientId, input, { complaint: input.complaint });
      await this.log(trx, actor, entryId, input.patientId, 'create', 'внесён в лист ожидания');
      return entryId;
    });
    return (await this.find(actor, { id }))[0]!;
  }

  async move(actor: Actor, id: string, date: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const w = await this.lock(trx, actor, id);
      if (w.status !== 'waiting') throw new ApiException('INVALID_STATUS', 'Пациента уже записали или сняли с листа. Обновите список.');
      await this.assertDate(trx, actor, date);
      const old = w.wanted_on as unknown as string;
      if (old === date) return;
      await trx.updateTable('waitlist_entry').set({ wanted_on: date }).where('id', '=', id).execute();
      await this.log(trx, actor, id, w.patient_id, 'update', `дата в листе ожидания: ${dayText(old)} → ${dayText(date)}`);
    });
  }

  async remove(actor: Actor, id: string, reason: string, comment?: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const w = await this.lock(trx, actor, id);
      if (w.status !== 'waiting') throw new ApiException('INVALID_STATUS', 'Пациента уже записали или сняли с листа. Обновите список.');
      const r = await this.directories.waitlistRemoveReason(trx, reason);
      if (r.code === 'other' && !comment) throw invalid('Причина «Другое»: напишите в комментарии, что случилось.');
      await trx
        .updateTable('waitlist_entry')
        .set({ status: 'removed', removed_by: actor.userId, removed_at: sql<Date>`now()`, remove_reason: r.name, remove_reason_id: r.id, remove_comment: comment })
        .where('id', '=', id)
        .execute();
      await this.log(trx, actor, id, w.patient_id, 'update', `снят с листа ожидания: ${r.name}`);
    });
  }

  /**
   * Отмена визита с переносом в лист — в транзакции отмены: если внести нельзя, визит остаётся в силе.
   * Пациент должен быть заблокирован: иначе двое внесут его дважды.
   */
  async addCancelled(trx: Trx, actor: Actor, visit: { id: string; patientId: string }, target: WaitlistTargetDto): Promise<void> {
    const waiting = await trx
      .selectFrom('waitlist_entry as w')
      .innerJoin('specialty as s', 's.id', 'w.specialty_id')
      .select('w.id')
      .where('w.patient_id', '=', visit.patientId)
      .where('w.status', '=', 'waiting')
      .where('s.name', '=', target.specialty)
      .executeTakeFirst();
    if (waiting) throw new ApiException('ALREADY_WAITING', 'Пациент уже ждёт в листе ожидания к этой специализации.');
    await this.insert(trx, actor, visit.patientId, target, { cancelled_appointment_id: visit.id });
  }

  /** Запись из листа: строка закрывается этим визитом. Второй сотрудник, открывший ту же строку, получит отказ. */
  async lockForBooking(trx: Trx, actor: ClinicScope, id: string, patientId: string): Promise<void> {
    const w = await this.lock(trx, actor, id);
    if (w.patient_id !== patientId) throw invalid('В листе ожидания другой пациент.');
    if (w.status !== 'waiting') throw new ApiException('WAITLIST_CLOSED', 'Пациента уже записали или сняли с листа ожидания. Обновите лист.');
  }

  async close(trx: Trx, id: string, appointmentId: string): Promise<void> {
    await trx.updateTable('waitlist_entry').set({ status: 'booked', appointment_id: appointmentId }).where('id', '=', id).execute();
  }

  // ------------------------------------------------------------- внутреннее

  /** Вызывающий уже держит график (ShiftsService.hold): врача в это время нельзя уволить. */
  private async insert(trx: Trx, actor: Actor, patientId: string, t: WaitlistTargetDto, extra: { complaint?: string; cancelled_appointment_id?: string }): Promise<string> {
    const specialty = await trx.selectFrom('specialty').select('id').where('name', '=', t.specialty).executeTakeFirst();
    if (!specialty) throw invalid('Укажите специализацию.');
    const taskTypeId = await this.directories.waitlistTaskTypeId(trx, t.taskType);
    if (t.doctorId) {
      const doctor = await this.staff.doctor(trx, actor, t.doctorId);
      if (doctor?.dismissed) throw invalid('Этот врач больше не работает. Выберите другого.');
      if (doctor?.specialty !== t.specialty) throw invalid('Врач не относится к выбранной специализации.');
    }
    await this.assertDate(trx, actor, t.date);
    const { id } = await trx
      .insertInto('waitlist_entry')
      .values({
        clinic_id: actor.clinicId,
        patient_id: patientId,
        specialty_id: specialty.id,
        task_type_id: taskTypeId,
        doctor_id: t.doctorId,
        wanted_on: t.date,
        note: t.note,
        created_by: actor.userId,
        ...extra,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  private async assertDate(trx: Trx, actor: Actor, date: string): Promise<void> {
    if (date < (await clinicToday(trx, actor.clinicId))) throw invalid('Эта дата уже прошла. Укажите сегодняшнюю или будущую.');
  }

  private async lock(trx: Trx, actor: ClinicScope, id: string) {
    const w = await trx.selectFrom('waitlist_entry').select(['patient_id', 'status', 'wanted_on']).where('id', '=', id).where('clinic_id', '=', actor.clinicId).forUpdate().executeTakeFirst();
    if (!w) throw notFound('Запись листа ожидания не найдена.');
    return w;
  }

  private async find(actor: Actor, by: { id: string } | { closed: boolean; patientId?: string }): Promise<WaitlistItemDto[]> {
    const rows = await this.db
      .selectFrom('waitlist_entry as w')
      .innerJoin('specialty as s', 's.id', 'w.specialty_id')
      .leftJoin('employee as d', 'd.id', 'w.doctor_id')
      .leftJoin('waitlist_task_type as t', 't.id', 'w.task_type_id')
      .leftJoin('appointment as a', 'a.id', 'w.cancelled_appointment_id')
      .leftJoin('appointment as b', 'b.id', 'w.appointment_id')
      .selectAll('w')
      .select(['s.name as specialty', 'd.last_name', 'd.first_name', 'd.middle_name', 'a.title', sql<Date | null>`lower(a.period)`.as('start'), 't.name as task_type'])
      .select(['b.title as booked_title', 'b.created_at as booked_at', 'b.created_by as booked_by', sql<Date | null>`lower(b.period)`.as('booked_start')])
      .where('w.clinic_id', '=', actor.clinicId)
      .$if('id' in by, (q) => q.where('w.id', '=', (by as { id: string }).id))
      .$if('closed' in by && by.patientId !== undefined, (q) => q.where('w.patient_id', '=', (by as { patientId: string }).patientId))
      .$if('closed' in by && !by.closed, (q) => q.where('w.status', '=', 'waiting').orderBy('w.wanted_on').orderBy('w.created_at'))
      .$if('closed' in by && by.closed, (q) => q.where('w.status', '<>', 'waiting').orderBy(sql`coalesce(w.removed_at, b.created_at)`, 'desc').limit(CLOSED_LIMIT))
      .execute();
    const patients = await this.patients.briefs(actor, [...new Set(rows.map((w) => w.patient_id))]);
    const names = await staffNames(this.db, rows.flatMap((w) => [w.created_by, w.removed_by, w.booked_by]).filter((x) => x !== null));
    return rows.map((w) => {
      const p = patients.get(w.patient_id)!;
      const closedAt = w.removed_at ?? w.booked_at;
      const closedBy = w.removed_by ?? w.booked_by;
      return {
        id: w.id,
        patientId: w.patient_id,
        patientName: p.fullName,
        patientPhone: p.phone,
        markers: p.markers,
        taskType: w.task_type ?? undefined,
        specialty: w.specialty,
        doctorId: w.doctor_id ?? undefined,
        doctorName: w.last_name && w.first_name ? shortNameOf({ last_name: w.last_name, first_name: w.first_name, middle_name: w.middle_name }) : undefined,
        date: w.wanted_on as unknown as string,
        complaint: w.complaint ?? undefined,
        note: w.note ?? undefined,
        cancelledVisit: w.cancelled_appointment_id && w.title && w.start ? { appointmentId: w.cancelled_appointment_id, title: w.title, start: w.start.toISOString() } : undefined,
        status: w.status as WaitlistItemDto['status'],
        createdAt: w.created_at.toISOString(),
        createdBy: names.get(w.created_by) ?? '',
        closed: closedAt
          ? {
              at: closedAt.toISOString(),
              by: (closedBy && names.get(closedBy)) ?? '',
              reason: w.remove_reason ?? undefined,
              comment: w.remove_comment ?? undefined,
              visit: w.appointment_id && w.booked_start ? { appointmentId: w.appointment_id, title: w.booked_title ?? '', start: w.booked_start.toISOString() } : undefined,
            }
          : undefined,
      };
    });
  }

  private log(trx: Trx, actor: Actor, id: string, patientId: string, action: string, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action, entity: 'waitlist', entityId: id, patientId, summary });
  }
}
