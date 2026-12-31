import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import { ChartsService } from './charts.service';
import { EncountersService } from './encounters.service';
import { PlansService } from './plans.service';
import {
  AddPlanItemDto,
  AddPlanStageDto,
  AgreePlanDto,
  CloseEncounterDto,
  DentalChartDto,
  DiarySnippetDto,
  DraftSavedDto,
  EncounterInputDto,
  EncounterViewDto,
  PlanBriefDto,
  SaveChartDto,
  SignedEstimateDto,
  StartVisitDto,
  StartVisitResultDto,
  TransferPlanDto,
  TreatmentPlanDto,
} from './treatment.dto';

const Id = (name = 'id') => Param(name, new ParseUUIDPipe());

@ApiTags('plans')
@Controller('plans')
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  @Get()
  @RequirePermission('plan.view')
  @ApiOkResponse({ type: [TreatmentPlanDto], description: 'Все планы пациента, старые сверху' })
  ofPatient(@CurrentActor() actor: Actor, @Query('patientId', new ParseUUIDPipe()) patientId: string): Promise<TreatmentPlanDto[]> {
    return this.plans.ofPatient(actor, patientId);
  }

  @Get(':id')
  @RequirePermission('plan.view')
  @ApiOkResponse({ type: TreatmentPlanDto })
  one(@CurrentActor() actor: Actor, @Id() id: string): Promise<TreatmentPlanDto> {
    return this.plans.one(actor, id);
  }

  @Get(':id/signed/:revision')
  @RequirePermission('plan.view')
  @ApiOkResponse({ type: SignedEstimateDto, description: 'Смета в том виде, в каком её подписал пациент' })
  signed(@CurrentActor() actor: Actor, @Id() id: string, @Param('revision', ParseIntPipe) revision: number): Promise<SignedEstimateDto> {
    return this.plans.signed(actor, id, revision);
  }

  @Post(':id/items')
  @RequirePermission('plan.edit')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Цену и состав берёт сервер. В подписанном плане позиция ждёт подписи' })
  addItem(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: AddPlanItemDto): Promise<void> {
    return this.plans.addItem(actor, id, dto);
  }

  @Post(':id/stages')
  @RequirePermission('plan.edit')
  @HttpCode(204)
  @ApiNoContentResponse()
  addStage(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: AddPlanStageDto): Promise<void> {
    return this.plans.addStage(actor, id, dto.title);
  }

  @Post(':id/transfer')
  @RequirePermission('plan.transfer')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'План ведёт другой врач. Состав, цены и подписи не меняются. По плану идёт приём — 409 INVALID_STATUS' })
  transfer(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: TransferPlanDto): Promise<void> {
    return this.plans.transfer(actor, id, dto);
  }

  @Post(':id/agree')
  @RequirePermission('plan.edit')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Подпись сметы целиком или её изменения. План изменился после печати — 409 VERSION_CONFLICT' })
  agree(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: AgreePlanDto): Promise<void> {
    return this.plans.agree(actor, id, dto.version);
  }
}

@ApiTags('patients')
@Controller('patients/:id')
export class PatientTreatmentController {
  constructor(
    private readonly plans: PlansService,
    private readonly charts: ChartsService,
  ) {}

  @Get('active-plans')
  @RequirePermission('patient.view')
  @ApiOkResponse({ type: [PlanBriefDto], description: 'Незавершённые лечения для карточки. Без права plan.view список пуст' })
  activePlans(@CurrentActor() actor: Actor, @Id() id: string): Promise<PlanBriefDto[]> {
    return this.plans.active(actor, id);
  }

  @Get('dental-charts')
  @RequirePermission('patient.medical.view')
  @ApiOkResponse({ type: [DentalChartDto], description: 'Снимки формулы, свежие сверху' })
  dentalCharts(@CurrentActor() actor: Actor, @Id() id: string): Promise<DentalChartDto[]> {
    return this.charts.ofPatient(actor, id);
  }
}

@ApiTags('dental-charts')
@Controller('dental-charts')
export class DentalChartsController {
  constructor(private readonly charts: ChartsService) {}

  @Post()
  @RequirePermission('plan.edit')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Снимок этого приёма или сегодняшний снимок плана перезаписывается, прежние остаются' })
  save(@CurrentActor() actor: Actor, @Body() dto: SaveChartDto): Promise<void> {
    return this.charts.save(actor, dto);
  }
}

@ApiTags('encounters')
@Controller('appointments/:id/start')
export class StartVisitController {
  constructor(private readonly encounters: EncountersService) {}

  @Post()
  @RequirePermission('appointment.start')
  @ApiCreatedResponse({ type: StartVisitResultDto, description: 'Нужен ровно один из planId и newPlan (ПЛН-05)' })
  start(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: StartVisitDto): Promise<StartVisitResultDto> {
    return this.encounters.start(actor, id, dto);
  }
}

/** Приём адресуется визитом: на один визит — один приём. */
@ApiTags('encounters')
@Controller('encounters/:appointmentId')
export class EncountersController {
  constructor(private readonly encounters: EncountersService) {}

  @Get()
  @RequirePermission('patient.medical.view')
  @ApiOkResponse({ type: EncounterViewDto })
  view(@CurrentActor() actor: Actor, @Id('appointmentId') id: string): Promise<EncounterViewDto> {
    return this.encounters.view(actor, id);
  }

  @Put()
  @RequirePermission('encounter.edit')
  @ApiOkResponse({ type: DraftSavedDto, description: 'Черновик дневника. Версия появляется при закрытии приёма' })
  async saveDraft(@CurrentActor() actor: Actor, @Id('appointmentId') id: string, @Body() dto: EncounterInputDto): Promise<DraftSavedDto> {
    return { savedAt: await this.encounters.saveDraft(actor, id, dto) };
  }

  @Post('close')
  @RequirePermission('encounter.edit')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Оказать можно только подписанные позиции плана этого приёма (ПЛН-06)' })
  close(@CurrentActor() actor: Actor, @Id('appointmentId') id: string, @Body() dto: CloseEncounterDto): Promise<void> {
    return this.encounters.close(actor, id, dto);
  }

  @Post('decline-treatment')
  @RequirePermission('encounter.edit')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Пациент отказался от лечения: дальше только консультация (ПЛН-07)' })
  decline(@CurrentActor() actor: Actor, @Id('appointmentId') id: string): Promise<void> {
    return this.encounters.declineTreatment(actor, id);
  }
}

@ApiTags('directories')
@Controller('directories/diary-snippets')
export class DiarySnippetsController {
  constructor(private readonly encounters: EncountersService) {}

  @Get()
  @RequirePermission('patient.view')
  @ApiOkResponse({ type: [DiarySnippetDto], description: 'Свои шаблоны дневника (ДНВ-02)' })
  list(@CurrentActor() actor: Actor): Promise<DiarySnippetDto[]> {
    return this.encounters.snippets(actor);
  }
}
