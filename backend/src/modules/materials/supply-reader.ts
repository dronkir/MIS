import { Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db, Trx } from '../../db/database';

export interface SupplyCost {
  supplyId: string;
  supplierId: string;
  supplier: string;
  invoiceNo: string;
  date: string;
  totalKop: number;
  /** Цены сверены с накладной. */
  checked: boolean;
}

/** Стоимость поставок для «Финансов». Отменённых здесь нет. */
@Injectable()
export class SupplyReader {
  async costs(db: Db | Trx, clinicId: string, supplyId?: string): Promise<SupplyCost[]> {
    return db
      .selectFrom('supply as s')
      .innerJoin('supplier as p', 'p.id', 's.supplier_id')
      .select([
        's.id as supplyId',
        's.supplier_id as supplierId',
        'p.name as supplier',
        's.invoice_no as invoiceNo',
        's.date',
        sql<number>`(SELECT sum(l.packs * l.pack_price_kop) FROM supply_line l WHERE l.supply_id = s.id)::bigint`.as('totalKop'),
        sql<boolean>`s.prices_checked_at IS NOT NULL`.as('checked'),
      ])
      .where('s.clinic_id', '=', clinicId)
      .where('s.cancelled_at', 'is', null)
      .$if(supplyId !== undefined, (q) => q.where('s.id', '=', supplyId!))
      .orderBy('s.seq')
      .execute();
  }
}

@Module({ providers: [SupplyReader], exports: [SupplyReader] })
export class SupplyReadModule {}
