import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { rub } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { BooksService } from '../books/books.service';
import { SettlementsService } from '../finance/settlements';
import { CatalogService, orderNo, seesCost, supplyNo } from './catalog.service';
import type { CheckPricesDto, NewSupplyDto } from './materials.dto';

const now = sql<Date>`now()`;

/** Поступления от поставщиков (МАТ-03). */
@Injectable()
export class SuppliesService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly books: BooksService,
    private readonly catalog: CatalogService,
    private readonly settlements: SettlementsService,
  ) {}

  /** Повторное нажатие не примет товар дважды: такая накладная уже есть. */
  async create(actor: Actor, input: NewSupplyDto): Promise<void> {
    // Без заказа товар принимает только управляющая: иначе в обход согласования можно купить что угодно.
    if (!input.orderId && !seesCost(actor)) throw new ApiException('ORDER_REQUIRED', 'Принять товар можно только по согласованному заказу.');
    await this.db.transaction().execute(async (trx) => {
      const books = await this.books.lock(trx, actor);
      this.books.assertNotFuture(books, input.date);
      const order = input.orderId ? await this.order(trx, actor, input.orderId) : undefined;
      if (!order && !input.supplier) throw invalid('Укажите поставщика.');
      const supplierId = order?.supplierId ?? (await this.books.supplier(trx, actor, input.supplier!)).id;
      const warehouse = await this.catalog.warehouse(trx, actor, input.warehouseId);
      const same = await trx
        .selectFrom('supply')
        .select('seq')
        .where('supplier_id', '=', supplierId)
        .where(sql`lower(invoice_no)`, '=', sql`lower(${input.invoiceNo})`)
        .where(sql`extract(year FROM date)`, '=', sql`extract(year FROM ${input.date}::date)`)
        .where('cancelled_at', 'is', null)
        .executeTakeFirst();
      if (same) throw new ApiException('DUPLICATE', `Накладная № ${input.invoiceNo} этого поставщика уже принята (${supplyNo(same.seq)}).`);

      const materials = await this.catalog.rows(trx, actor, input.lines.map((l) => l.materialId));
      const got = new Map<string, number>();
      for (const l of input.lines) {
        const m = materials.get(l.materialId)!;
        if (m.medicine && (!l.lot || !l.expiry)) throw invalid(`${m.name}: для лекарства обязательны серия и срок годности.`);
        if (l.expiry && l.expiry < books.today) throw new ApiException('EXPIRED', `${m.name}: срок годности истёк, такой товар не принимаем.`);
        got.set(m.id, (got.get(m.id) ?? 0) + l.packs);
      }
      if (order) {
        for (const [id, packs] of got) {
          const line = order.lines.get(id);
          const left = line ? line.packs - line.received : 0;
          if (packs > left) throw new ApiException('OVER_ORDER', `${materials.get(id)!.name}: по заказу осталось принять ${left} уп. Лишнее верните или закажите отдельно.`);
        }
      }

      const seq = await this.books.nextSeq(trx, actor, 'supply');
      const { id } = await trx
        .insertInto('supply')
        .values({ clinic_id: actor.clinicId, seq, date: input.date, supplier_id: supplierId, invoice_no: input.invoiceNo, order_id: order?.id, warehouse_id: warehouse.id, created_by: actor.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      const lines = await trx
        .insertInto('supply_line')
        .values(input.lines.map((l, position) => ({ supply_id: id, position, material_id: l.materialId, packs: l.packs, lot: l.lot, expiry: l.expiry, pack_price_kop: order?.lines.get(l.materialId)?.priceKop || materials.get(l.materialId)!.packPriceKop })))
        .returning(['id', 'material_id', 'packs'])
        .execute();
      await trx.insertInto('stock_batch').values(lines.map((l) => ({ supply_line_id: l.id, warehouse_id: warehouse.id, qty: l.packs * materials.get(l.material_id)!.packSize }))).execute();
      if (order) await this.receive(trx, order.id, got);
      await this.log(trx, actor, 'create', id, `поступление ${supplyNo(seq)}, накладная ${input.invoiceNo}, склад «${warehouse.name}»${order ? `, заказ ${orderNo(order.seq)}` : ''}`);
    });
  }

  /** Управляющая сверила цены с накладной. Сумма поставки меняется, поэтому зачёт предоплаты делается заново. */
  async checkPrices(actor: Actor, id: string, { prices }: CheckPricesDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const s = await this.locked(trx, actor, id);
      if (s.cancelled_at) throw new ApiException('INVALID_STATUS', 'Поступление отменено.');
      if (await this.settlements.isPaid(trx, actor, id)) throw new ApiException('ALREADY_PAID', 'Поставка уже оплачена: сначала отмените оплату в «Финансах».');
      const lines = await this.lines(trx, id);
      const priceOf = new Map(prices.map((p) => [p.lineId, p.packPriceKop]));
      const missing = lines.find((l) => !priceOf.has(l.id));
      if (missing) throw invalid(`${missing.name}: укажите цену упаковки.`);
      for (const l of lines) await trx.updateTable('supply_line').set({ pack_price_kop: priceOf.get(l.id)! }).where('id', '=', l.id).execute();
      await this.settlements.release(trx, actor, { supplyId: id });
      await trx.updateTable('supply').set({ prices_checked_at: now, prices_checked_by: actor.userId }).where('id', '=', id).execute();
      // В справочнике остаётся цена последней поставки, даже если сверяют более раннюю.
      await sql`
        UPDATE material m SET pack_price_kop = x.pack_price_kop
          FROM (SELECT DISTINCT ON (l.material_id) l.material_id, l.pack_price_kop
                  FROM supply_line l JOIN supply s ON s.id = l.supply_id
                 WHERE l.material_id IN (SELECT material_id FROM supply_line WHERE supply_id = ${id})
                   AND s.prices_checked_at IS NOT NULL AND s.cancelled_at IS NULL
                 ORDER BY l.material_id, s.date DESC, s.posting DESC, l.position DESC) x
         WHERE m.id = x.material_id`.execute(trx);
      await this.log(trx, actor, 'update', id, `поступление ${supplyNo(s.seq)}: цены сверены, ${rub(lines.reduce((n, l) => n + l.packs * priceOf.get(l.id)!, 0))}`);
    });
  }

  /** Отменить можно, пока товар не двигали, не считали и не оплатили. Заказ снова ждёт товар. */
  async cancel(actor: Actor, id: string, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const s = await this.locked(trx, actor, id);
      if (s.cancelled_at) throw new ApiException('INVALID_STATUS', 'Поступление уже отменено.');
      if (await this.settlements.isPaid(trx, actor, id)) throw new ApiException('ALREADY_PAID', 'Поставка оплачена: сначала отмените оплату в «Финансах».');
      await this.catalog.assertNotCounted(trx, s.posting, [s.warehouse_id]);
      const back = new Map<string, number>();
      for (const l of await this.lines(trx, id)) {
        const taken = await trx.updateTable('stock_batch').set({ qty: 0 }).where('supply_line_id', '=', l.id).where('warehouse_id', '=', s.warehouse_id).where('qty', '=', l.packs * l.pack_size).returning('id').executeTakeFirst();
        if (!taken) throw new ApiException('ALREADY_USED', `${l.name}: товар уже перемещали или списывали, отменить поступление нельзя.`);
        back.set(l.material_id, (back.get(l.material_id) ?? 0) - l.packs);
      }
      if (s.order_id) await this.receive(trx, s.order_id, back);
      await this.settlements.release(trx, actor, { supplyId: id });
      await trx.updateTable('supply').set({ cancelled_at: now, cancelled_by: actor.userId, cancel_reason: reason }).where('id', '=', id).execute();
      await this.log(trx, actor, 'cancel', id, `поступление ${supplyNo(s.seq)} отменено: ${reason}`);
    });
  }

  // ------------------------------------------------------------- внутреннее

  private async locked(trx: Trx, actor: Actor, id: string) {
    await this.books.lock(trx, actor);
    const s = await trx.selectFrom('supply').select(['seq', 'posting', 'warehouse_id', 'order_id', 'cancelled_at']).where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!s) throw notFound('Поступление не найдено.');
    return s;
  }

  private lines(trx: Trx, supplyId: string) {
    return trx
      .selectFrom('supply_line as l')
      .innerJoin('material as m', 'm.id', 'l.material_id')
      .select(['l.id', 'l.material_id', 'l.packs', 'm.name', 'm.pack_size'])
      .where('l.supply_id', '=', supplyId)
      .orderBy('l.position')
      .execute();
  }

  private async order(trx: Trx, actor: Actor, id: string) {
    const o = await trx.selectFrom('material_order').select(['id', 'seq', 'status', 'supplier_id']).where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!o) throw notFound('Заказ не найден.');
    if (o.status !== 'approved' && o.status !== 'partial') throw new ApiException('INVALID_STATUS', 'По этому заказу принимать нельзя: он не согласован или уже закрыт.');
    const lines = await trx.selectFrom('material_order_line').select(['material_id', 'packs', 'received_packs', 'pack_price_kop']).where('order_id', '=', id).execute();
    return { id: o.id, seq: o.seq, supplierId: o.supplier_id, lines: new Map(lines.map((l) => [l.material_id, { packs: l.packs, received: l.received_packs, priceKop: l.pack_price_kop }])) };
  }

  /** Плюс — приняли по заказу, минус — отменили поступление. Статус заказа следует за количеством. */
  private async receive(trx: Trx, orderId: string, packs: Map<string, number>): Promise<void> {
    for (const [materialId, n] of packs) {
      await trx.updateTable('material_order_line').set({ received_packs: sql`received_packs + ${n}` }).where('order_id', '=', orderId).where('material_id', '=', materialId).execute();
    }
    const { all, any } = await trx
      .selectFrom('material_order_line')
      .select([sql<boolean>`bool_and(received_packs = packs)`.as('all'), sql<boolean>`bool_or(received_packs > 0)`.as('any')])
      .where('order_id', '=', orderId)
      .executeTakeFirstOrThrow();
    await trx.updateTable('material_order').set({ status: all ? 'received' : any ? 'partial' : 'approved', reason: null }).where('id', '=', orderId).execute();
  }

  private log(trx: Trx, actor: Actor, action: string, id: string, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action, entity: 'supply', entityId: id, summary });
  }
}
