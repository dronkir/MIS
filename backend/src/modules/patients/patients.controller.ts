import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiExtraModels, ApiNoContentResponse, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { RequirePermission, SignedIn } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import { HealthService } from './health.service';
import {
  AlertInputDto,
  ComplaintDto,
  ComplaintInputDto,
  ConfirmHealthFormDto,
  DoctorAlertDto,
  HealthAnswerDto,
  HealthFormInputDto,
  MarkDocumentDto,
  MarkersInputDto,
  MarkerTypeDto,
  NewPatientDto,
  PatientDto,
  PatientListItemDto,
  PatientSummaryDto,
  RemoveAlertDto,
  ResolveComplaintDto,
  ReviewSubmissionDto,
  TimelineEventDto,
  UpdatePatientDto,
} from './patients.dto';
import { PatientsService } from './patients.service';
import { SubmissionsService } from './submissions.service';

const Id = (name = 'id') => Param(name, new ParseUUIDPipe());

@ApiTags('patients')
@ApiExtraModels(HealthAnswerDto)
@Controller('patients')
export class PatientsController {
  constructor(
    private readonly patients: PatientsService,
    private readonly health: HealthService,
    private readonly submissions: SubmissionsService,
  ) {}

  @Get()
  @RequirePermission('patient.view')
  @ApiQuery({ name: 'q', required: false, description: 'Части ФИО или телефона' })
  @ApiOkResponse({ type: [PatientListItemDto], description: 'Не больше 50, с активной жалобой сверху' })
  search(@CurrentActor() actor: Actor, @Query('q') q?: string | string[]): Promise<PatientListItemDto[]> {
    return this.patients.search(actor, String(q ?? '').slice(0, 200));
  }

  @Post()
  @RequirePermission('appointment.create')
  @ApiCreatedResponse({ type: PatientDto, description: 'Возможный дубль — 409 POSSIBLE_DUPLICATE, повтор с force создаёт карточку' })
  create(@CurrentActor() actor: Actor, @Body() dto: NewPatientDto): Promise<PatientDto> {
    return this.patients.create(actor, dto);
  }

  @Get(':id')
  @RequirePermission('patient.view')
  @ApiOkResponse({ type: PatientSummaryDto, description: 'Состав зависит от прав. Открытие пишется в журнал действий' })
  summary(@CurrentActor() actor: Actor, @Id() id: string): Promise<PatientSummaryDto> {
    return this.patients.summary(actor, id);
  }

  @Patch(':id')
  @RequirePermission('patient.edit')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Меняются только переданные поля' })
  update(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: UpdatePatientDto): Promise<void> {
    return this.patients.update(actor, id, dto);
  }

  @Get(':id/timeline')
  @RequirePermission('patient.card.view')
  @ApiOkResponse({ type: [TimelineEventDto] })
  timeline(@CurrentActor() actor: Actor, @Id() id: string): Promise<TimelineEventDto[]> {
    return this.patients.timeline(actor, id);
  }

  @Put(':id/markers')
  @RequirePermission('patient.edit')
  @HttpCode(204)
  @ApiNoContentResponse()
  setMarkers(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: MarkersInputDto): Promise<void> {
    return this.patients.setMarkers(actor, id, dto.markers);
  }

  @Post(':id/complaints')
  @RequirePermission('patient.view')
  @ApiCreatedResponse({ type: ComplaintDto })
  addComplaint(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ComplaintInputDto): Promise<ComplaintDto> {
    return this.patients.addComplaint(actor, id, dto.text);
  }

  @Post(':id/complaints/:complaintId/resolve')
  @RequirePermission('patient.card.view')
  @HttpCode(204)
  @ApiNoContentResponse()
  resolveComplaint(@CurrentActor() actor: Actor, @Id() id: string, @Id('complaintId') complaintId: string, @Body() dto: ResolveComplaintDto): Promise<void> {
    return this.patients.resolveComplaint(actor, id, complaintId, dto.reason);
  }

  @Post(':id/documents')
  @RequirePermission('patient.card.view')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'ИДС подписывает врач (consent.ids.sign), остальное — patient.edit' })
  markDocument(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: MarkDocumentDto): Promise<void> {
    return this.patients.markDocument(actor, id, dto);
  }

  @Post(':id/reminders/stop')
  @RequirePermission('patient.edit')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Пациент отказался от напоминаний. Возвращает их новая подпись согласия' })
  stopReminders(@CurrentActor() actor: Actor, @Id() id: string): Promise<void> {
    return this.patients.stopReminders(actor, id);
  }

  @Put(':id/health-form')
  @RequirePermission('health_form.edit')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Новая версия анкеты, прежние сохраняются' })
  saveHealthForm(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: HealthFormInputDto): Promise<void> {
    return this.health.saveByDoctor(actor, id, dto.answers);
  }

  @Post(':id/health-form/confirm')
  @RequirePermission('health_form.edit')
  @HttpCode(204)
  @ApiNoContentResponse()
  confirmHealthForm(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ConfirmHealthFormDto): Promise<void> {
    return this.health.confirm(actor, id, dto.version);
  }

  @Post(':id/alerts')
  @RequirePermission('health_form.edit')
  @ApiCreatedResponse({ type: DoctorAlertDto })
  addAlert(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: AlertInputDto): Promise<DoctorAlertDto> {
    return this.health.addAlert(actor, id, dto.text);
  }

  @Post(':id/alerts/:alertId/remove')
  @RequirePermission('health_form.edit')
  @HttpCode(204)
  @ApiNoContentResponse()
  removeAlert(@CurrentActor() actor: Actor, @Id() id: string, @Id('alertId') alertId: string, @Body() dto: RemoveAlertDto): Promise<void> {
    return this.health.removeAlert(actor, id, alertId, dto.reason);
  }

  @Post(':id/submissions/:submissionId/review')
  @RequirePermission('patient.edit')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Принятые поля переносятся в карточку, остальные отклоняются' })
  reviewSubmission(@CurrentActor() actor: Actor, @Id() id: string, @Id('submissionId') submissionId: string, @Body() dto: ReviewSubmissionDto): Promise<void> {
    return this.submissions.review(actor, id, submissionId, dto);
  }
}

@ApiTags('directories')
@Controller('directories/markers')
export class MarkersController {
  constructor(private readonly patients: PatientsService) {}

  @Get()
  @SignedIn()
  @ApiOkResponse({ type: [MarkerTypeDto] })
  list(): Promise<MarkerTypeDto[]> {
    return this.patients.markerTypes();
  }
}
