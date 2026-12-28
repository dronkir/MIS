import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { sql } from 'kysely';
import { type Db, InjectDb } from '../../db/database';
import { AllowDevice } from '../auth/access';
import { type ClinicScope, CurrentScope } from '../auth/actor';
import { RosterStore } from '../roster/roster.store';
import { ShiftsModule, ShiftsService } from '../roster/shifts.service';
import { clinicDays } from '../schedule/schedule.service';
import { StaffModule } from '../staff/staff.module';
import { StaffService } from '../staff/staff.service';
import { buildBoard } from './board';

const NOW_KINDS = ['invite', 'in_progress', 'waiting', 'opens', 'closed'] as const;

class BoardDoctorDto {
  @ApiProperty() fullName!: string;
  @ApiProperty() specialty!: string;
}
class BoardNowDto {
  @ApiProperty({ enum: NOW_KINDS }) kind!: (typeof NOW_KINDS)[number];
  @ApiPropertyOptional({ format: 'date-time', description: 'invite: на какое время записан приглашённый' }) start?: string;
  @ApiPropertyOptional({ description: 'invite: растёт с каждым сигналом' }) seq?: number;
  @ApiPropertyOptional({ format: 'date-time', description: 'opens: начало ближайшей смены' }) at?: string;
}
class BoardVisitDto {
  @ApiProperty({ format: 'date-time' }) start!: string;
  @ApiPropertyOptional({ type: BoardDoctorDto, description: 'Если принимает не тот врач, что сейчас в кабинете' }) doctor?: BoardDoctorDto;
  @ApiProperty() arrived!: boolean;
  @ApiPropertyOptional({ format: 'date-time', description: 'Приём задерживается: примерное начало' }) delayedTo?: string;
}
class BoardRoomDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional({ type: BoardDoctorDto }) doctor?: BoardDoctorDto;
  @ApiProperty({ type: BoardNowDto }) now!: BoardNowDto;
  @ApiProperty({ type: [BoardVisitDto] }) next!: BoardVisitDto[];
}
class BoardDto {
  @ApiProperty({ type: [BoardRoomDto] }) rooms!: BoardRoomDto[];
}

const iso = (ms?: number) => (ms === undefined ? undefined : new Date(ms).toISOString());

@Injectable()
export class BoardService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly roster: RosterStore,
    private readonly shifts: ShiftsService,
    private readonly staff: StaffService,
  ) {}

  /** Табло спрашивает раз в три секунды, поэтому берём только нужные колонки и ни одной о пациенте. */
  async board(scope: ClinicScope): Promise<BoardDto> {
    const { clinicId } = scope;
    const { today } = await this.roster.clock(this.db, clinicId);
    const [day] = await clinicDays(this.db, clinicId, today, today);
    const [rooms, doctors, shifts, visits] = await Promise.all([
      this.db.selectFrom('room').select(['id', 'name']).where('clinic_id', '=', clinicId).where('is_active', '=', true).orderBy('sort_order').orderBy('name').execute(),
      this.staff.doctors(scope),
      this.shifts.list(clinicId, today, today),
      this.db
        .selectFrom('appointment')
        .select(['doctor_id', 'room_id', 'status', 'started_at', 'called_seq', sql<Date>`lower(period)`.as('start'), sql<Date>`upper(period)`.as('end')])
        .where('clinic_id', '=', clinicId)
        .where('status', 'in', ['booked', 'confirmed', 'arrived', 'in_chair'])
        .where(sql<boolean>`period && tstzrange(${day!.start}, ${day!.end}) AND lower(period) >= ${day!.start}`)
        .execute(),
    ]);
    const board = buildBoard(
      Date.now(),
      rooms,
      new Map(doctors.map((d) => [d.id, { fullName: d.fullName, specialty: d.specialty }])),
      visits.map((v) => ({
        doctorId: v.doctor_id,
        roomId: v.room_id,
        status: v.status,
        start: v.start.getTime(),
        end: v.end.getTime(),
        startedAt: v.started_at?.getTime(),
        calledSeq: v.called_seq ?? undefined,
      })),
      shifts.map((s) => ({ ...s, start: Date.parse(s.start), end: Date.parse(s.end) })),
    );
    return {
      rooms: board.map((r) => ({
        ...r,
        now: { ...r.now, start: iso(r.now.start), at: iso(r.now.at) },
        next: r.next.map((v) => ({ ...v, start: iso(v.start)!, delayedTo: iso(v.delayedTo) })),
      })),
    };
  }
}

@ApiTags('board')
@Controller('board')
class BoardController {
  constructor(private readonly service: BoardService) {}

  @Get()
  @AllowDevice(['board'], 'appointment.arrive')
  @ApiOkResponse({ type: BoardDto, description: 'Табло в холле: кабинеты, врачи и время записи. Сведений о пациентах нет' })
  board(@CurrentScope() scope: ClinicScope): Promise<BoardDto> {
    return this.service.board(scope);
  }
}

@Module({ imports: [ShiftsModule, StaffModule], controllers: [BoardController], providers: [BoardService] })
export class BoardModule {}
