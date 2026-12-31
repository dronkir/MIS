import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { invalid } from '../../common/errors';
import { RequirePermission, SignedIn } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import { ActiveDto, CancelReasonDto, CancelReasonInputDto, DiagnosisDto, Icd10ImportDto, Icd10ResultDto, LeadSourceDto, LeadSourceInputDto } from './directories.dto';
import { DirectoriesService } from './directories.service';
import { CategoryDto, CategoryInputDto, IdDto, ImportDto, ImportResultDto, PriceInputDto, PricelistServiceDto, ServiceDto, ServiceIdsDto, ServiceInputDto, UpdateServiceDto } from './pricelist.dto';
import { PricelistService } from './pricelist.service';

const Id = () => Param('id', new ParseUUIDPipe());

@ApiTags('pricelist')
@Controller('services')
@RequirePermission('pricelist.manage')
export class ServicesController {
  constructor(private readonly pricelist: PricelistService) {}

  @Get()
  @ApiOkResponse({ type: [PricelistServiceDto], description: 'Весь прейскурант с черновиками, архивом и историей цен' })
  list(@CurrentActor() actor: Actor): Promise<PricelistServiceDto[]> {
    return this.pricelist.all(actor);
  }

  @Post()
  @ApiCreatedResponse({ type: IdDto, description: 'Новая услуга — черновик, пока её не включат' })
  create(@CurrentActor() actor: Actor, @Body() dto: ServiceInputDto): Promise<IdDto> {
    return this.pricelist.createService(actor, dto);
  }

  @Post('import')
  @HttpCode(200)
  @ApiOkResponse({ type: ImportResultDto, description: 'Всё или ничего. dryRun показывает изменения и ошибки, ничего не сохраняя' })
  import(@CurrentActor() actor: Actor, @Body() dto: ImportDto): Promise<ImportResultDto> {
    return this.pricelist.import(actor, dto);
  }

  @Post('activate')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Включает заполненные услуги, в том числе из архива' })
  activate(@CurrentActor() actor: Actor, @Body() dto: ServiceIdsDto): Promise<void> {
    return this.pricelist.activate(actor, dto.ids);
  }

  @Patch(':id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Карточка и состав сохраняются целиком' })
  update(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: UpdateServiceDto): Promise<void> {
    return this.pricelist.updateService(actor, id, dto);
  }

  @Post(':id/archive')
  @HttpCode(204)
  @ApiNoContentResponse()
  archive(@CurrentActor() actor: Actor, @Id() id: string): Promise<void> {
    return this.pricelist.archive(actor, id);
  }

  @Post(':id/prices')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Цена с даты. На ту же дату — исправляет' })
  setPrice(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: PriceInputDto): Promise<void> {
    return this.pricelist.setPrice(actor, id, dto);
  }

  @Delete(':id/prices/:from')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Отменяет цену, которая ещё не вступила в силу' })
  cancelPrice(@CurrentActor() actor: Actor, @Id() id: string, @Param('from') from: string): Promise<void> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(Date.parse(from))) throw invalid('Проверьте дату цены.');
    return this.pricelist.cancelPrice(actor, id, from);
  }
}

@ApiTags('pricelist')
@Controller('service-categories')
@RequirePermission('pricelist.manage')
export class ServiceCategoriesController {
  constructor(private readonly pricelist: PricelistService) {}

  @Get()
  @ApiOkResponse({ type: [CategoryDto] })
  list(@CurrentActor() actor: Actor): Promise<CategoryDto[]> {
    return this.pricelist.categories(actor);
  }

  @Post()
  @ApiCreatedResponse({ type: IdDto })
  create(@CurrentActor() actor: Actor, @Body() dto: CategoryInputDto): Promise<IdDto> {
    return this.pricelist.createCategory(actor, dto);
  }

  @Patch(':id')
  @HttpCode(204)
  @ApiNoContentResponse()
  update(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: CategoryInputDto): Promise<void> {
    return this.pricelist.updateCategory(actor, id, dto);
  }
}

/** Читают все вошедшие, меняет только управляющая. */
@ApiTags('directories')
@Controller('directories')
@SignedIn()
export class DirectoriesController {
  constructor(
    private readonly pricelist: PricelistService,
    private readonly directories: DirectoriesService,
  ) {}

  @Get('services')
  @ApiOkResponse({ type: [ServiceDto], description: 'Действующие и архивные услуги с ценой на сегодня' })
  services(@CurrentActor() actor: Actor): Promise<ServiceDto[]> {
    return this.pricelist.services(actor);
  }

  @Get('icd10')
  @ApiOkResponse({ type: [DiagnosisDto], description: 'Стоматологический раздел МКБ-10 (ДНВ-03)' })
  icd10(): Promise<DiagnosisDto[]> {
    return this.directories.icd10();
  }

  @Post('icd10/import')
  @HttpCode(200)
  @RequirePermission('pricelist.manage')
  @ApiOkResponse({ type: Icd10ResultDto })
  importIcd10(@CurrentActor() actor: Actor, @Body() dto: Icd10ImportDto): Promise<Icd10ResultDto> {
    return this.directories.importIcd10(actor, dto);
  }

  @Get('cancel-reasons')
  @ApiOkResponse({ type: [CancelReasonDto], description: 'Вместе с выключенными' })
  cancelReasons(): Promise<CancelReasonDto[]> {
    return this.directories.cancelReasons();
  }

  @Post('cancel-reasons')
  @RequirePermission('pricelist.manage')
  @ApiCreatedResponse({ type: IdDto })
  addCancelReason(@CurrentActor() actor: Actor, @Body() dto: CancelReasonInputDto): Promise<IdDto> {
    return this.directories.addCancelReason(actor, dto);
  }

  @Patch('cancel-reasons/:id')
  @HttpCode(204)
  @RequirePermission('pricelist.manage')
  @ApiNoContentResponse({ description: 'Включить или выключить' })
  setCancelReason(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ActiveDto): Promise<void> {
    return this.directories.setCancelReasonActive(actor, id, dto.active);
  }

  @Get('lead-sources')
  @ApiOkResponse({ type: [LeadSourceDto], description: 'Вместе с выключенными' })
  leadSources(): Promise<LeadSourceDto[]> {
    return this.directories.leadSources();
  }

  @Post('lead-sources')
  @RequirePermission('pricelist.manage')
  @ApiCreatedResponse({ type: IdDto })
  addLeadSource(@CurrentActor() actor: Actor, @Body() dto: LeadSourceInputDto): Promise<IdDto> {
    return this.directories.addLeadSource(actor, dto);
  }

  @Patch('lead-sources/:id')
  @HttpCode(204)
  @RequirePermission('pricelist.manage')
  @ApiNoContentResponse({ description: 'Включить или выключить' })
  setLeadSource(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ActiveDto): Promise<void> {
    return this.directories.setLeadSourceActive(actor, id, dto.active);
  }

  @Get('waitlist-task-types')
  @ApiOkResponse({ type: [LeadSourceDto], description: 'Типы задач листа ожидания. Вместе с выключенными' })
  waitlistTaskTypes(): Promise<LeadSourceDto[]> {
    return this.directories.waitlistList('waitlist_task_type');
  }

  @Post('waitlist-task-types')
  @RequirePermission('pricelist.manage')
  @ApiCreatedResponse({ type: IdDto })
  addWaitlistTaskType(@CurrentActor() actor: Actor, @Body() dto: LeadSourceInputDto): Promise<IdDto> {
    return this.directories.addWaitlistValue(actor, 'waitlist_task_type', dto.name);
  }

  @Patch('waitlist-task-types/:id')
  @HttpCode(204)
  @RequirePermission('pricelist.manage')
  @ApiNoContentResponse({ description: 'Включить или выключить' })
  setWaitlistTaskType(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ActiveDto): Promise<void> {
    return this.directories.setWaitlistValueActive(actor, 'waitlist_task_type', id, dto.active);
  }

  @Get('waitlist-remove-reasons')
  @ApiOkResponse({ type: [LeadSourceDto], description: 'Причины снятия с листа ожидания. Вместе с выключенными' })
  waitlistRemoveReasons(): Promise<LeadSourceDto[]> {
    return this.directories.waitlistList('waitlist_remove_reason');
  }

  @Post('waitlist-remove-reasons')
  @RequirePermission('pricelist.manage')
  @ApiCreatedResponse({ type: IdDto })
  addWaitlistRemoveReason(@CurrentActor() actor: Actor, @Body() dto: LeadSourceInputDto): Promise<IdDto> {
    return this.directories.addWaitlistValue(actor, 'waitlist_remove_reason', dto.name);
  }

  @Patch('waitlist-remove-reasons/:id')
  @HttpCode(204)
  @RequirePermission('pricelist.manage')
  @ApiNoContentResponse({ description: 'Включить или выключить' })
  setWaitlistRemoveReason(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ActiveDto): Promise<void> {
    return this.directories.setWaitlistValueActive(actor, 'waitlist_remove_reason', id, dto.active);
  }
}
