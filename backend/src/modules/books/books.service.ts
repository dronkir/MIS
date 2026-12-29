import { HttpStatus, Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid } from '../../common/errors';
import { clinicToday } from '../../common/text';
import type { Db, Trx } from '../../db/database';
import type { Actor } from '../auth/actor';

export interface Books {
  /** С этого дня ведётся учёт. */
  startDate: string;
  /** Период закрыт по этот день включительно. */
  closedThrough: string | null;
  /** Сегодня по времени клиники. */
  today: string;
}

type Numbered = 'fin_operation' | 'material_order' | 'supply' | 'stock_move' | 'stock_receipt' | 'inventory';
type Keyed = 'fin_operation' | 'material_order' | 'stock_move' | 'inventory';

/** Номер документа, как на экране: «П-0012». */
export const docNo = (prefix: string, seq: number) => `${prefix}-${String(seq).padStart(4, '0')}`;
export const denied = (message: string) => new ApiException('PERMISSION_DENIED', message, HttpStatus.FORBIDDEN);

/** Общее для финансов и материалов: очередь изменений, номера документов, повторы и поставщики. */
@Injectable()
export class BooksService {
  /**
   * Первый шаг любого изменения в финансах и материалах. Деньги и остатки клиники меняет одна транзакция за раз,
   * поэтому проверка «хватает ли» и списание не расходятся.
   */
  async lock(trx: Trx, actor: Actor): Promise<Books> {
    const b = await trx.selectFrom('books').select(['start_date', 'closed_through']).where('clinic_id', '=', actor.clinicId).forUpdate().executeTakeFirst();
    if (!b) throw new ApiException('BOOKS_NOT_OPEN', 'Учёт клиники не начат. Сообщите администратору системы.');
    return { startDate: b.start_date, closedThrough: b.closed_through, today: await clinicToday(trx, actor.clinicId) };
  }

  /** Номера идут подряд: очередь уже держит lock. */
  async nextSeq(trx: Trx, actor: Actor, table: Numbered): Promise<number> {
    const { rows } = await sql<{ n: number }>`SELECT coalesce(max(seq), 0) + 1 AS n FROM ${sql.table(table)} WHERE clinic_id = ${actor.clinicId}`.execute(trx);
    return rows[0]!.n;
  }

  /** true — эта операция уже проведена. Тот же ключ с другими данными — ошибка. */
  async isRepeat(trx: Trx, actor: Actor, table: Keyed, key: string, input: object): Promise<boolean> {
    const { rows } = await sql<{ same: boolean }>`
      SELECT fingerprint = ${JSON.stringify(input)}::jsonb AS same FROM ${sql.table(table)} WHERE clinic_id = ${actor.clinicId} AND idempotency_key = ${key}`.execute(trx);
    if (rows.length === 0) return false;
    if (!rows[0]!.same) throw new ApiException('IDEMPOTENCY_MISMATCH', 'Эта операция уже проведена с другими данными. Обновите экран и проверьте список.');
    return true;
  }

  /** Поставщик по названию без учёта регистра. Нового заводит сразу. */
  async supplier(trx: Trx, actor: Actor, name: string): Promise<{ id: string; name: string }> {
    const known = await trx.selectFrom('supplier').select(['id', 'name']).where('clinic_id', '=', actor.clinicId).where(sql`lower(name)`, '=', sql`lower(${name})`).executeTakeFirst();
    return known ?? (await trx.insertInto('supplier').values({ clinic_id: actor.clinicId, name }).returning(['id', 'name']).executeTakeFirstOrThrow());
  }

  async supplierNames(db: Db, clinicId: string): Promise<string[]> {
    return (await db.selectFrom('supplier').select('name').where('clinic_id', '=', clinicId).orderBy('name').execute()).map((s) => s.name);
  }

  assertNotFuture(books: Books, date: string): void {
    if (date > books.today) throw invalid('Дата не может быть в будущем.');
  }
}

@Module({ providers: [BooksService], exports: [BooksService] })
export class BooksModule {}
