import { Injectable } from '@nestjs/common';
import { type Db, InjectDb } from '../../db/database';
import type { Actor } from '../auth/actor';
import { CatalogService } from './catalog.service';
import { InventoryService } from './inventory.service';
import type { MaterialsDto } from './materials.dto';
import { ReceiptsService } from './receipts.service';

/** Всё, что показывает раздел «Материалы», на один момент времени. */
@Injectable()
export class MaterialsReader {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly inventory: InventoryService,
    private readonly receipts: ReceiptsService,
  ) {}

  async view(actor: Actor): Promise<MaterialsDto> {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => ({
        ...(await this.catalog.view(trx, actor)),
        inventories: await this.inventory.list(trx, actor),
        receipts: await this.receipts.list(trx, actor),
        responsibles: await this.inventory.responsibles(trx, actor),
      }));
  }
}
