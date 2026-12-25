import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { shortNameOf } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import { type Actor, can } from '../auth/actor';
import { PatientReader } from '../patients/patient-reader';
import type { EmployeeDto, Position } from '../staff/staff.dto';
import { StaffService } from '../staff/staff.service';
import { CORRECTION_REASONS, dateText, OTHER_REASON, type RosterCell, sameCell, shiftText, timeText, type WorkShift } from './roster.cells';
import type { RoomDto, RosterCellDto, RosterCellInputDto, RosterChangeDto, RosterViewDto } from './roster.dto';
import { type ClinicClock, firstDay, RosterStore } from './roster.store';
import { RosterVisits } from './visits';

const POSITION_ORDER: Position[] = ['doctor', 'assistant', 'admin', 'operator', 'manager', 'other'];
const POSITION_LABEL: Record<Position, string> = {
  doctor: 'Врач',
  assistant: 'Ассистент',
  admin: 'Администратор',
  operator: 'Оператор КЦ',
  manager: 'Управляющий',
  other: 'Другая должность',
};

const nameOf = (e: EmployeeDto) => shortNameOf({ last_name: e.lastName, first_name: e.firstName, middle_name: e.middleName || null });
const positionText = (e: EmployeeDto) =>
  e.position === 'other' ? (e.jobTitle ?? POSITION_LABEL.other) : e.position === 'doctor' && e.specialty ? `Врач, ${e.specialty}` : POSITION_LABEL[e.position];

/** График работы и табель (ГРФ-01…11). Утверждённый месяц в черновик не возвращается. */
@Injectable()
export class RosterService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly staff: StaffService,
    private readonly store: RosterStore,
    private readonly visits: RosterVisits,
    private readonly patients: PatientReader,
  ) {}

  rooms(actor: Actor): Promise<RoomDto[]> {
    return this.db.selectFrom('room').select(['id', 'name']).where('clinic_id', '=', actor.clinicId).where('is_active', '=', true).orderBy('sort_order').orderBy('name').execute();
  }

  /** Всё читается одним снимком: версия на экране обязана относиться к показанным сменам. */
  view(actor: Actor, month: string): Promise<RosterViewDto> {
    const { clinicId } = actor;
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const period = await this.store.month(trx, clinicId, month);
        const employees = await this.staff.employees(actor, trx);
        const days = await this.store.days(trx, clinicId, month, 'current');
        const plan = await this.store.days(trx, clinicId, month, 'plan');
        const corrections = can(actor, 'roster.manage')
          ? await trx.selectFrom('roster_correction').selectAll().where('clinic_id', '=', clinicId).where('month', '=', firstDay(month)).orderBy('id', 'desc').execute()
          : [];
        const stranded = await this.visits.stranded(trx, clinicId, month);
        const patients = can(actor, 'patient.view') ? await this.patients.briefs(actor, [...new Set(stranded.map((v) => v.patientId))], trx) : undefined;

        const names = new Map(employees.map((e) => [e.id, nameOf(e)]));
        const name = (id: string | null) => (id && names.get(id)) || '—';
        return {
          period: {
            month,
            status: period.status,
            version: period.version,
            ...(period.approvedAt && { approvedAt: period.approvedAt.toISOString(), approvedBy: name(period.approvedBy) }),
          },
          rows: employees
            .filter((e) => !e.dismissedAt || days.has(e.id) || plan.has(e.id))
            .sort((a, b) => POSITION_ORDER.indexOf(a.position) - POSITION_ORDER.indexOf(b.position))
            .map((e) => ({
              employeeId: e.id,
              name: name(e.id),
              position: e.position,
              positionText: positionText(e),
              dismissedAt: e.dismissedAt,
              plan: plan.get(e.id) ?? {},
              days: days.get(e.id) ?? {},
            })),
          corrections: corrections.map((c) => ({
            id: String(c.id),
            employeeId: c.employee_id,
            date: c.date,
            before: c.before as unknown as RosterCellDto | null,
            after: c.after as unknown as RosterCellDto | null,
            reason: c.reason,
            comment: c.comment ?? undefined,
            at: c.created_at.toISOString(),
            who: name(c.created_by),
          })),
          strandedVisits: stranded.map((v) => ({
            id: v.id,
            start: v.start.toISOString(),
            patientName: patients?.get(v.patientId)?.shortName ?? '—',
            doctorName: name(v.doctorId),
          })),
        };
      });
  }

  change(actor: Actor, month: string, input: RosterChangeDto): Promise<{ changed: number }> {
    const { clinicId } = actor;
    return this.db.transaction().execute(async (trx) => {
      await this.store.lock(trx, clinicId);
      const approved = (await this.store.month(trx, clinicId, month)).status === 'approved';
      if (approved && !can(actor, 'roster.manage')) {
        throw new ApiException('PERMISSION_DENIED', 'Месяц утверждён. Менять табель может только управляющая.', HttpStatus.FORBIDDEN);
      }
      const employees = await this.staff.employees(actor, trx);
      const e = employees.find((x) => x.id === input.employeeId);
      if (!e) throw notFound('Сотрудник не найден.');
      const clock = await this.store.clock(trx, clinicId);

      const dates = [...new Set(input.dates)].sort();
      if (dates.some((d) => !isDayOf(month, d))) throw invalid('День не относится к этому месяцу.');
      // Уволенному можно исправить отработанное, но не поставить новые смены.
      if (e.dismissedAt && dates.some((d) => d > e.dismissedAt!)) throw new ApiException('DISMISSED', `Сотрудник уволен ${dateText(e.dismissedAt)}.`);
      if (input.cell?.kind === 'no_show' && dates.some((d) => d > clock.today)) throw invalid('Неявку нельзя поставить на будущий день.');

      const after = await this.cell(trx, actor, input.cell, e, clock);
      const { reason, comment } = input;
      if (approved) {
        if (!reason || !CORRECTION_REASONS.includes(reason)) throw new ApiException('REASON_REQUIRED', 'Месяц утверждён. Укажите причину изменения.', HttpStatus.UNPROCESSABLE_ENTITY);
        if (reason === OTHER_REASON && !comment) throw new ApiException('REASON_REQUIRED', 'Для причины «Другое» напишите, что произошло.', HttpStatus.UNPROCESSABLE_ENTITY);
      }

      const days = (await this.store.days(trx, clinicId, month, 'current', e.id)).get(e.id) ?? {};
      const changes = dates.map((date) => ({ date, before: days[date] ?? null, after })).filter((c) => !sameCell(c.before, c.after));
      if (changes.length === 0) throw new ApiException('NO_CHANGES', 'Ничего не изменилось.');
      const changed = changes.map((c) => c.date);
      await this.assertRoomFree(trx, e, changed, after, employees);

      const strandedBefore = approved && !input.confirmVisits ? new Set((await this.visits.stranded(trx, clinicId, month)).map((v) => v.id)) : null;
      await this.store.touch(trx, clinicId, month);
      await this.store.put(trx, clinicId, month, e.id, new Map(changes.map((c) => [c.date, c.after])));
      if (approved) {
        await this.store.correct(trx, actor, month, e.id, changes, reason!, comment);
        await this.store.publish(trx, clinicId, month, { employeeId: e.id, dates: changed });
      }
      if (strandedBefore) {
        const visits = (await this.visits.stranded(trx, clinicId, month)).filter((v) => !strandedBefore.has(v.id)).length;
        // Ошибка отменяет транзакцию: без подтверждения не сохраняется ничего.
        if (visits > 0) {
          throw new ApiException('VISITS_AFFECTED', `Без врача останутся записанные пациенты: ${visits}. Их нужно перенести или отменить в расписании.`, HttpStatus.CONFLICT, { visits });
        }
      }
      // Причину в общий журнал не пишем: «Болезнь» — сведения о здоровье, она видна только в табеле.
      await this.audit.write(trx, actor, {
        action: approved ? 'timesheet.correct' : 'roster.update',
        entity: 'roster',
        entityId: month,
        summary: `${nameOf(e)}: ${changed.map(dateText).join(', ')}`,
      });
      return { changed: changed.length };
    });
  }

  approve(actor: Actor, month: string, version: number): Promise<void> {
    const { clinicId } = actor;
    return this.db.transaction().execute(async (trx) => {
      await this.store.lock(trx, clinicId);
      const period = await this.store.month(trx, clinicId, month);
      if (period.status === 'approved') throw new ApiException('ALREADY_APPROVED', 'График уже утверждён.');
      if (period.version !== version) throw new ApiException('VERSION_CONFLICT', 'График изменился, пока вы его проверяли. Обновите страницу.');

      const employees = new Map((await this.staff.employees(actor, trx)).map((e) => [e.id, e]));
      const days = await this.store.days(trx, clinicId, month, 'current');
      const work = [...days].flatMap(([id, cells]) => Object.values(cells).flatMap((c) => (c.kind === 'work' ? [{ e: employees.get(id)!, position: c.position }] : [])));
      if (work.length === 0) throw invalid('В графике нет ни одной смены.');
      const moved = work.find((x) => x.position !== x.e.position);
      if (moved) throw new ApiException('POSITION_CHANGED', `${nameOf(moved.e)}: должность изменилась. Поставьте смены заново.`);

      const columns = ['clinic_id', 'month', 'employee_id', 'date', 'kind', 'position', 'from_min', 'to_min', 'room_id'] as const;
      await trx
        .insertInto('roster_entry')
        .columns([...columns, 'layer'])
        .expression((eb) =>
          eb
            .selectFrom('roster_entry')
            .select([...columns, sql<string>`'plan'`.as('layer')])
            .where('clinic_id', '=', clinicId)
            .where('month', '=', firstDay(month))
            .where('layer', '=', 'current'),
        )
        .execute();
      await trx
        .updateTable('roster_month')
        .set({ status: 'approved', approved_at: sql<Date>`now()`, approved_by: actor.employeeId, version: version + 1 })
        .where('clinic_id', '=', clinicId)
        .where('month', '=', firstDay(month))
        .execute();
      await this.store.publish(trx, clinicId, month);
      await this.audit.write(trx, actor, { action: 'roster.approve', entity: 'roster', entityId: month, summary: `график утверждён: ${month}` });
    });
  }

  /** Проверяет ввод и дописывает должность на день смены. */
  private async cell(trx: Trx, actor: Actor, input: RosterCellInputDto | null, e: EmployeeDto, clock: ClinicClock): Promise<RosterCell | null> {
    if (!input) return null;
    if (input.kind !== 'work') return { kind: input.kind };
    const withRoom = e.position === 'doctor' || e.position === 'assistant';
    const rooms = withRoom ? new Set((await trx.selectFrom('room').select('id').where('clinic_id', '=', actor.clinicId).where('is_active', '=', true).execute()).map((r) => r.id)) : null;
    const list = [...input.shifts!].sort((a, b) => a.from - b.from);
    const shifts = list.map((s, i): WorkShift => {
      const ok = [s.from, s.to].every((t) => t >= 0 && t <= 1440 && t % 15 === 0);
      if (!ok || s.from >= s.to) throw invalid('Проверьте время: начало раньше конца, шаг 15 минут.');
      if (i > 0 && s.from < list[i - 1]!.to) throw invalid('Интервалы работы пересекаются.');
      if (!rooms) return { from: s.from, to: s.to };
      const roomId = s.roomId?.toLowerCase();
      if (roomId && !rooms.has(roomId)) throw invalid('Кабинет не найден.');
      if (e.position === 'doctor') {
        if (!roomId) throw invalid('Укажите кабинет: без него к врачу нельзя записать пациента.');
        if (s.from < clock.openMin || s.to > clock.closeMin) throw invalid(`Врач принимает в часы работы клиники, с ${timeText(clock.openMin)} до ${timeText(clock.closeMin)}.`);
      }
      return { from: s.from, to: s.to, ...(roomId && { roomId }) };
    });
    return { kind: 'work', shifts, position: e.position };
  }

  /** РАС-04: понятный отказ вместо ошибки ограничения roster_entry_room_no_overlap. */
  private async assertRoomFree(trx: Trx, e: EmployeeDto, dates: string[], cell: RosterCell | null, employees: EmployeeDto[]): Promise<void> {
    if (cell?.kind !== 'work' || cell.position !== 'doctor') return;
    const clash = await trx
      .selectFrom('roster_entry')
      .select(['employee_id', 'date', 'from_min', 'to_min'])
      .where('layer', '=', 'current')
      .where('position', '=', 'doctor')
      .where('employee_id', '<>', e.id)
      .where('date', 'in', dates)
      .where((eb) => eb.or(cell.shifts.map((s) => eb.and([eb('room_id', '=', s.roomId!), eb('from_min', '<', s.to), eb('to_min', '>', s.from)]))))
      .orderBy('date')
      .orderBy('from_min')
      .executeTakeFirst();
    if (!clash) return;
    const other = employees.find((x) => x.id === clash.employee_id);
    throw new ApiException('ROOM_TAKEN', `${dateText(clash.date)}: кабинет занят, ${other ? nameOf(other) : 'другой врач'} работает в нём ${shiftText({ from: clash.from_min!, to: clash.to_min! })}.`);
  }
}

function isDayOf(month: string, date: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !date.startsWith(month)) return false;
  const day = Number(date.slice(8));
  const [y, m] = month.split('-').map(Number);
  return day >= 1 && day <= new Date(Date.UTC(y!, m!, 0)).getUTCDate();
}
