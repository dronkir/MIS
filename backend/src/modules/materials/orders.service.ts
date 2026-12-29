import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { BooksService, denied } from '../books/books.service';
import { CatalogService, orderNo, seesCost } from './catalog.service';
import type { DecisionDto, NewOrderDto, OrderStatus } from './materials.dto';

const now = sql<Date>`now()`;

/** Заказы поставщикам (МАТ-02). */
@Injectable()
export class OrdersService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly books: BooksService,
    private readonly catalog: CatalogService,
  ) {}

  async create(actor: Actor, key: string, input: NewOrderDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.books.lock(trx, actor);
      if (await this.books.isRepeat(trx, actor, 'material_order', key, input)) return;
      const materials = await this.catalog.rows(trx, actor, input.lines.map((l) => l.materialId));
      const supplier = await this.books.supplier(trx, actor, input.supplier);
      const seq = await this.books.nextSeq(trx, actor, 'material_order');
      // Заказ управляющей согласования не ждёт: согласует его она же.
      const own = seesCost(actor);
      const { id } = await trx
        .insertInto('material_order')
        .values({
          clinic_id: actor.clinicId,
          seq,
          supplier_id: supplier.id,
          status: own ? 'approved' : 'review',
          comment: input.comment,
          idempotency_key: key,
          fingerprint: JSON.stringify(input),
          created_by: actor.userId,
          ...(own && { decided_by: actor.userId, decided_at: now }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx.insertInto('material_order_line').values(input.lines.map((l, position) => ({ order_id: id, material_id: l.materialId, position, packs: l.packs, pack_price_kop: materials.get(l.materialId)!.packPriceKop }))).execute();
      await this.log(trx, actor, 'create', id, `заказ ${orderNo(seq)}, ${supplier.name}${own ? ', согласован' : ', ждёт согласования'}`);
    });
  }

  async decide(actor: Actor, id: string, { approve, reason }: DecisionDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const o = await this.locked(trx, actor, id);
      if (o.status !== 'review') throw new ApiException('INVALID_STATUS', 'Заказ уже рассмотрен.');
      if (!approve && !reason) throw invalid('Укажите, почему заказ отклонён.');
      await trx
        .updateTable('material_order')
        .set({ status: approve ? 'approved' : 'rejected', reason: approve ? null : reason, decided_by: actor.userId, decided_at: now })
        .where('id', '=', id)
        .execute();
      await this.log(trx, actor, 'update', id, `заказ ${orderNo(o.seq)} ${approve ? 'согласован' : `отклонён: ${reason}`}`);
    });
  }

  /** Частично полученный заказ закрывается: остаток больше не ждём, полученное остаётся. */
  async cancel(actor: Actor, id: string, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const o = await this.locked(trx, actor, id);
      // После согласования заказ уже мог уйти поставщику.
      if (o.status !== 'review' && !seesCost(actor)) throw denied('Согласованный заказ отменяет управляющая.');
      if (!['review', 'approved', 'partial'].includes(o.status)) throw new ApiException('INVALID_STATUS', 'Этот заказ уже закрыт.');
      await trx.updateTable('material_order').set({ status: o.status === 'partial' ? 'received' : 'cancelled', reason }).where('id', '=', id).execute();
      await this.log(trx, actor, 'cancel', id, `заказ ${orderNo(o.seq)} ${o.status === 'partial' ? 'закрыт с недопоставкой' : 'отменён'}: ${reason}`);
    });
  }

  private async locked(trx: Trx, actor: Actor, id: string): Promise<{ seq: number; status: OrderStatus }> {
    await this.books.lock(trx, actor);
    const o = await trx.selectFrom('material_order').select(['seq', 'status']).where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!o) throw notFound('Заказ не найден.');
    return o as { seq: number; status: OrderStatus };
  }

  private log(trx: Trx, actor: Actor, action: string, id: string, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action, entity: 'material_order', entityId: id, summary });
  }
}
