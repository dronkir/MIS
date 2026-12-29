import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Idempotent, IdempotencyKey } from '../../common/idempotency';
import { RequirePermission } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import { ReasonDto } from '../staff/staff.dto';
import { CatalogService } from './catalog.service';
import { InventoryService } from './inventory.service';
import { ApplyInventoryDto, CheckPricesDto, CreatedInventoryDto, DecisionDto, InventoryCountsDto, MaterialPatchDto, MaterialsDto, NewFoundBatchDto, NewInventoryDto, NewMaterialDto, NewOrderDto, NewStockMoveDto, NewSupplyDto, NewWarehouseDto } from './materials.dto';
import { MaterialsReader } from './materials.reader';
import { OrdersService } from './orders.service';
import { ReceiptsService } from './receipts.service';
import { StockService } from './stock.service';
import { SuppliesService } from './supplies.service';

const Id = () => Param('id', new ParseUUIDPipe());

@ApiTags('materials')
@Controller()
export class MaterialsController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly orders: OrdersService,
    private readonly supplies: SuppliesService,
    private readonly stock: StockService,
    private readonly inventory: InventoryService,
    private readonly receipts: ReceiptsService,
    private readonly reader: MaterialsReader,
  ) {}

  @Get('materials')
  @RequirePermission('materials.manage')
  @ApiOkResponse({ type: MaterialsDto, description: 'Закупочных цен нет в ответе без права materials.cost.view' })
  view(@CurrentActor() actor: Actor): Promise<MaterialsDto> {
    return this.reader.view(actor);
  }

  @Post('materials')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse()
  addMaterial(@CurrentActor() actor: Actor, @Body() dto: NewMaterialDto): Promise<void> {
    return this.catalog.addMaterial(actor, dto);
  }

  @Patch('materials/:id')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Единица и размер упаковки не меняются' })
  updateMaterial(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: MaterialPatchDto): Promise<void> {
    return this.catalog.updateMaterial(actor, id, dto);
  }

  @Post('warehouses')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse()
  addWarehouse(@CurrentActor() actor: Actor, @Body() dto: NewWarehouseDto): Promise<void> {
    return this.catalog.addWarehouse(actor, dto.name);
  }

  @Post('material-orders')
  @RequirePermission('materials.manage')
  @Idempotent()
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Заказ управляющей согласован сразу, заказ ассистента ждёт её решения' })
  createOrder(@CurrentActor() actor: Actor, @IdempotencyKey() key: string, @Body() dto: NewOrderDto): Promise<void> {
    return this.orders.create(actor, key, dto);
  }

  @Post('material-orders/:id/decision')
  @RequirePermission('materials.cost.view')
  @HttpCode(204)
  @ApiNoContentResponse()
  decideOrder(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: DecisionDto): Promise<void> {
    return this.orders.decide(actor, id, dto);
  }

  @Post('material-orders/:id/cancel')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'После согласования отменяет только управляющая' })
  cancelOrder(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ReasonDto): Promise<void> {
    return this.orders.cancel(actor, id, dto.reason);
  }

  @Post('supplies')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Повторная накладная поставщика за тот же год не принимается' })
  createSupply(@CurrentActor() actor: Actor, @Body() dto: NewSupplyDto): Promise<void> {
    return this.supplies.create(actor, dto);
  }

  @Post('supplies/:id/check-prices')
  @RequirePermission('materials.cost.view')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Зачёт предоплаты снимается: сумма поставки изменилась' })
  checkPrices(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: CheckPricesDto): Promise<void> {
    return this.supplies.checkPrices(actor, id, dto);
  }

  @Post('supplies/:id/cancel')
  @RequirePermission('materials.cost.view')
  @HttpCode(204)
  @ApiNoContentResponse()
  cancelSupply(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ReasonDto): Promise<void> {
    return this.supplies.cancel(actor, id, dto.reason);
  }

  @Post('stock-moves')
  @RequirePermission('materials.manage')
  @Idempotent()
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Партии подбирает сервер: первой уходит та, что раньше истекает' })
  move(@CurrentActor() actor: Actor, @IdempotencyKey() key: string, @Body() dto: NewStockMoveDto): Promise<void> {
    return this.stock.move(actor, key, dto);
  }

  @Post('stock-moves/:id/cancel')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Ассистент отменяет только свои документы за сегодня' })
  cancelMove(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ReasonDto): Promise<void> {
    return this.stock.cancelMove(actor, id, dto.reason);
  }

  @Post('inventories')
  @RequirePermission('materials.manage')
  @Idempotent()
  @ApiCreatedResponse({ type: CreatedInventoryDto, description: 'Черновик с номером. По складу открыт только один' })
  createInventory(@CurrentActor() actor: Actor, @IdempotencyKey() key: string, @Body() dto: NewInventoryDto): Promise<CreatedInventoryDto> {
    return this.inventory.create(actor, key, dto);
  }

  @Patch('inventories/:id/counts')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Остатки не меняются' })
  saveCounts(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: InventoryCountsDto): Promise<void> {
    return this.inventory.saveCounts(actor, id, dto.counts);
  }

  @Post('inventories/:id/found')
  @RequirePermission('materials.manage')
  @Idempotent()
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Партия, которой нет в учёте склада. На остатки не влияет до проведения' })
  addFound(@CurrentActor() actor: Actor, @Id() id: string, @IdempotencyKey() key: string, @Body() dto: NewFoundBatchDto): Promise<void> {
    return this.inventory.addFound(actor, id, key, dto);
  }

  @Delete('inventories/:id/found/:foundId')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Только в черновике' })
  removeFound(@CurrentActor() actor: Actor, @Id() id: string, @Param('foundId', new ParseUUIDPipe()) foundId: string): Promise<void> {
    return this.inventory.removeFound(actor, id, foundId);
  }

  @Post('stock-receipts/:id/check-prices')
  @RequirePermission('materials.cost.view')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Цены новых партий. Цена в справочнике не меняется' })
  checkReceiptPrices(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: CheckPricesDto): Promise<void> {
    return this.receipts.checkPrices(actor, id, dto);
  }

  @Post('inventories/:id/apply')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Создаёт списание недостачи и оприходование излишков и найденного. Отменить нельзя' })
  applyInventory(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ApplyInventoryDto): Promise<void> {
    return this.inventory.apply(actor, id, dto.shortageCause);
  }

  @Post('inventories/:id/cancel')
  @RequirePermission('materials.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Только черновик' })
  cancelInventory(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ReasonDto): Promise<void> {
    return this.inventory.cancel(actor, id, dto.reason);
  }
}
