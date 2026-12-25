import { applyDecorators, Body, Controller, createParamDecorator, type ExecutionContext, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiHeader, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import type { FastifyRequest } from 'fastify';
import { invalid } from '../../common/errors';
import { RequirePermission, SignedIn } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import { FiscalService } from '../fiscal/fiscal.service';
import {
  AdvanceDto,
  ClinicStatusDto,
  CloseShiftDto,
  CreditDto,
  DiscountDecisionDto,
  DiscountPresetDto,
  DiscountPresetInputDto,
  DiscountRequestDto,
  DiscountRequestedDto,
  DiscountRequestInputDto,
  FiscalProblemDto,
  PayDto,
  PaymentContextDto,
  PresetActiveDto,
  ReceiptDto,
  RefundableDto,
  RefundDto,
  ShiftTotalsDto,
  ToPayItemDto,
} from './billing.dto';
import { CashShiftsService } from './cash-shifts.service';
import { DiscountsService } from './discounts.service';
import { PaymentsService } from './payments.service';

const Id = (name = 'id') => Param(name, new ParseUUIDPipe());

/** Один ключ на одно нажатие. Без него денежная операция не выполняется. */
const IdempotencyKey = createParamDecorator((_: unknown, ctx: ExecutionContext): string => {
  const key = ctx.switchToHttp().getRequest<FastifyRequest>().headers['idempotency-key'];
  if (!isUUID(key)) throw invalid('Нет ключа операции. Обновите экран.');
  return (key as string).toLowerCase();
});
const Idempotent = () => applyDecorators(ApiHeader({ name: 'Idempotency-Key', required: true, description: 'UUID операции. Повтор с тем же ключом вернёт прежний результат' }));

@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('payments/queue')
  @RequirePermission('payment.create')
  @ApiOkResponse({ type: [ToPayItemDto], description: 'Закрытые приёмы, которые ждут кассира' })
  toPay(@CurrentActor() actor: Actor): Promise<ToPayItemDto[]> {
    return this.payments.toPay(actor);
  }

  @Get('appointments/:id/payment')
  @RequirePermission('payment.create')
  @ApiOkResponse({ type: PaymentContextDto })
  context(@CurrentActor() actor: Actor, @Id() id: string): Promise<PaymentContextDto> {
    return this.payments.context(actor, id);
  }

  @Post('payments')
  @RequirePermission('payment.create')
  @Idempotent()
  @ApiCreatedResponse({ type: [ReceiptDto], description: 'Чеки. Остаток визита уходит в долг' })
  pay(@CurrentActor() actor: Actor, @IdempotencyKey() key: string, @Body() dto: PayDto): Promise<ReceiptDto[]> {
    return this.payments.pay(actor, key, dto);
  }

  @Post('payments/credit')
  @RequirePermission('payment.create')
  @ApiCreatedResponse({ type: ReceiptDto, description: 'Чек «Передача в кредит». Повтор возвращает тот же чек' })
  credit(@CurrentActor() actor: Actor, @Body() dto: CreditDto): Promise<ReceiptDto> {
    return this.payments.credit(actor, dto);
  }

  @Post('payments/advance')
  @RequirePermission('payment.create')
  @Idempotent()
  @ApiCreatedResponse({ type: [ReceiptDto] })
  advance(@CurrentActor() actor: Actor, @IdempotencyKey() key: string, @Body() dto: AdvanceDto): Promise<ReceiptDto[]> {
    return this.payments.advance(actor, key, dto);
  }

  @Post('refunds')
  @RequirePermission('refund.create')
  @Idempotent()
  @ApiCreatedResponse({ type: [ReceiptDto] })
  refund(@CurrentActor() actor: Actor, @IdempotencyKey() key: string, @Body() dto: RefundDto): Promise<ReceiptDto[]> {
    return this.payments.refund(actor, key, dto);
  }

  @Get('patients/:id/refundable')
  @RequirePermission('refund.create')
  @ApiOkResponse({ type: [RefundableDto] })
  refundable(@CurrentActor() actor: Actor, @Id() id: string): Promise<RefundableDto[]> {
    return this.payments.refundable(actor, id);
  }

  @Get('patients/:id/receipts')
  @RequirePermission('patient.card.view')
  @ApiOkResponse({ type: [ReceiptDto], description: 'Свежие сверху' })
  receipts(@CurrentActor() actor: Actor, @Id() id: string): Promise<ReceiptDto[]> {
    return this.payments.receiptsOf(actor, id);
  }
}

@ApiTags('cash-shifts')
@Controller('cash-shifts')
export class CashShiftsController {
  constructor(private readonly shifts: CashShiftsService) {}

  @Get('current')
  @SignedIn()
  @ApiOkResponse({ type: ClinicStatusDto })
  status(@CurrentActor() actor: Actor): Promise<ClinicStatusDto> {
    return this.shifts.status(actor);
  }

  @Get('current/totals')
  @RequirePermission('payment.create')
  @ApiOkResponse({ type: ShiftTotalsDto })
  totals(@CurrentActor() actor: Actor): Promise<ShiftTotalsDto> {
    return this.shifts.totals(actor);
  }

  @Post('open')
  @RequirePermission('payment.create')
  @HttpCode(204)
  @ApiNoContentResponse()
  open(@CurrentActor() actor: Actor): Promise<void> {
    return this.shifts.open(actor);
  }

  @Post('close')
  @RequirePermission('payment.create')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Печатается Z-отчёт. Пока в «К оплате» есть пациенты, смена не закрывается' })
  close(@CurrentActor() actor: Actor, @Body() dto: CloseShiftDto): Promise<void> {
    return this.shifts.close(actor, dto.number);
  }

  @Post('x-report')
  @RequirePermission('payment.create')
  @HttpCode(204)
  @ApiNoContentResponse()
  x(@CurrentActor() actor: Actor): Promise<void> {
    return this.shifts.printX(actor);
  }
}

@ApiTags('fiscal')
@Controller('fiscal/receipts')
export class FiscalController {
  constructor(
    private readonly shifts: CashShiftsService,
    private readonly fiscal: FiscalService,
  ) {}

  @Get('problems')
  @RequirePermission('payment.create')
  @ApiOkResponse({ type: [FiscalProblemDto], description: 'Непробитые чеки (КСС-07)' })
  problems(@CurrentActor() actor: Actor): Promise<FiscalProblemDto[]> {
    return this.shifts.problems(actor);
  }

  @Post(':id/correction')
  @RequirePermission('payment.create')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Сначала сверяется с кассой: напечатанный чек второй раз не пробивается' })
  correct(@CurrentActor() actor: Actor, @Id() id: string): Promise<void> {
    return this.fiscal.punch(actor, id);
  }
}

@ApiTags('discounts')
@Controller()
export class DiscountsController {
  constructor(private readonly discounts: DiscountsService) {}

  @Get('directories/discounts')
  @SignedIn()
  @ApiOkResponse({ type: [DiscountPresetDto], description: 'Вместе с выключенными' })
  presets(@CurrentActor() actor: Actor): Promise<DiscountPresetDto[]> {
    return this.discounts.presets(actor);
  }

  @Post('directories/discounts')
  @RequirePermission('discount.approve')
  @HttpCode(204)
  @ApiNoContentResponse()
  addPreset(@CurrentActor() actor: Actor, @Body() dto: DiscountPresetInputDto): Promise<void> {
    return this.discounts.addPreset(actor, dto);
  }

  @Patch('directories/discounts/:id')
  @RequirePermission('discount.approve')
  @HttpCode(204)
  @ApiNoContentResponse()
  setPreset(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: PresetActiveDto): Promise<void> {
    return this.discounts.setPresetActive(actor, id, dto.active);
  }

  @Post('discount-requests')
  @RequirePermission('payment.create')
  @ApiCreatedResponse({ type: DiscountRequestedDto })
  async request(@CurrentActor() actor: Actor, @Body() dto: DiscountRequestInputDto): Promise<DiscountRequestedDto> {
    return { requestId: await this.discounts.request(actor, dto) };
  }

  @Get('discount-requests')
  @RequirePermission('discount.approve')
  @ApiOkResponse({ type: [DiscountRequestDto], description: 'Ждут решения управляющей' })
  pending(@CurrentActor() actor: Actor): Promise<DiscountRequestDto[]> {
    return this.discounts.pending(actor);
  }

  @Post('discount-requests/:id/decision')
  @RequirePermission('discount.approve')
  @HttpCode(204)
  @ApiNoContentResponse()
  decide(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: DiscountDecisionDto): Promise<void> {
    return this.discounts.decide(actor, id, dto.approve);
  }
}
