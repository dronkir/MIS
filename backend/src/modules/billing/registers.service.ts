import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, notFound } from '../../common/errors';
import { clinicToday } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import type { Actor } from '../auth/actor';

export interface Register {
  id: string;
  roomId: string;
  name: string;
  atolUrl: string | null;
  open: boolean;
  current: boolean;
}

/** Кассы кабинетов. Сколько их, решают строки cash_register, а не код. */
@Injectable()
export class RegistersService {
  constructor(@InjectDb() private readonly db: Db) {}

  /**
   * Действующие кассы. «Моя» — выбранная на этом рабочем месте, иначе касса кабинета, где сотрудник сегодня
   * по графику, иначе единственная. Не угадали — не выбрана ни одна: деньги не должны уйти в чужой ящик.
   */
  async list(db: Db | Trx, actor: Actor): Promise<Register[]> {
    const rows = await db
      .selectFrom('cash_register as c')
      .innerJoin('room as r', 'r.id', 'c.room_id')
      .select(['c.id', 'c.room_id as roomId', 'r.name', 'c.atol_url as atolUrl'])
      .select((eb) => eb.exists(eb.selectFrom('cash_shift as s').select('s.id').whereRef('s.register_id', '=', 'c.id').where('s.closed_at', 'is', null)).as('open'))
      .where('c.clinic_id', '=', actor.clinicId)
      .where('c.is_active', '=', true)
      .orderBy('r.sort_order')
      .orderBy('r.name')
      .execute();
    const mine = await this.mine(db, actor, rows);
    return rows.map((r) => ({ ...r, open: Boolean(r.open), current: r.id === mine }));
  }

  async current(db: Db | Trx, actor: Actor): Promise<Register> {
    const register = (await this.list(db, actor)).find((r) => r.current);
    if (!register) throw new ApiException('REGISTER_NOT_CHOSEN', 'Выберите свою кассу в разделе «Касса».');
    return register;
  }

  /** Выбор действует до выхода и только на этом рабочем месте. */
  async select(actor: Actor, roomId: string): Promise<void> {
    const register = (await this.list(this.db, actor)).find((r) => r.roomId === roomId);
    if (!register) throw notFound('Кассы в этом кабинете нет.');
    await this.db.updateTable('user_session').set({ cash_register_id: register.id }).where('id', '=', actor.sessionId).execute();
  }

  private async mine(db: Db | Trx, actor: Actor, rows: { id: string; roomId: string }[]): Promise<string | undefined> {
    const session = await db.selectFrom('user_session').select('cash_register_id').where('id', '=', actor.sessionId).executeTakeFirst();
    if (rows.some((r) => r.id === session?.cash_register_id)) return session!.cash_register_id!;
    const shifts = await db
      .selectFrom('roster_entry')
      .select('room_id')
      .distinct()
      .where('clinic_id', '=', actor.clinicId)
      .where('employee_id', '=', actor.employeeId)
      .where('layer', '=', 'current')
      .where('room_id', 'is not', null)
      .where('date', '=', sql<string>`${await clinicToday(db as Trx, actor.clinicId)}::date`)
      .execute();
    const byRoster = rows.filter((r) => shifts.some((s) => s.room_id === r.roomId));
    const [only, second] = byRoster.length > 0 ? byRoster : rows;
    return second ? undefined : only?.id;
  }
}
