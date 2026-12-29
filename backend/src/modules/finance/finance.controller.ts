import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Idempotent, IdempotencyKey } from '../../common/idempotency';
import { RequirePermission } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import { ReasonDto } from '../staff/staff.dto';
import { ClosePeriodDto, FinanceDto, NewFinOperationDto } from './finance.dto';
import { FinanceService } from './finance.service';

@ApiTags('finance')
@Controller()
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get('finance')
  @RequirePermission('finance.manage')
  @ApiOkResponse({ type: FinanceDto })
  view(@CurrentActor() actor: Actor): Promise<FinanceDto> {
    return this.finance.view(actor);
  }

  @Post('finance/operations')
  @RequirePermission('finance.manage')
  @Idempotent()
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Остаток счёта не может стать отрицательным ни в один день' })
  create(@CurrentActor() actor: Actor, @IdempotencyKey() key: string, @Body() dto: NewFinOperationDto): Promise<void> {
    return this.finance.create(actor, key, dto);
  }

  @Post('finance/operations/:id/cancel')
  @RequirePermission('finance.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Комиссия отменяется вместе с перемещением. Строки из кассы не отменяются' })
  cancel(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: ReasonDto): Promise<void> {
    return this.finance.cancel(actor, id, dto.reason);
  }

  @Post('finance/periods/close')
  @RequirePermission('finance.manage')
  @HttpCode(204)
  @ApiNoContentResponse()
  close(@CurrentActor() actor: Actor, @Body() dto: ClosePeriodDto): Promise<void> {
    return this.finance.closePeriod(actor, dto.through);
  }

  @Post('finance/periods/reopen')
  @RequirePermission('finance.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Причина остаётся в журнале действий' })
  reopen(@CurrentActor() actor: Actor, @Body() dto: ReasonDto): Promise<void> {
    return this.finance.reopenPeriod(actor, dto.reason);
  }

  @Post('supplies/:id/offset-prepayment')
  @RequirePermission('finance.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Зачёт предоплаты поставщику. Деньги со счёта второй раз не списываются' })
  offset(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    return this.finance.offsetPrepayment(actor, id);
  }
}
