import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import { RequirePermission, SignedIn } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import { ApproveRosterDto, MonthPipe, RoomDto, RosterChangeDto, RosterChangedDto, RosterViewDto } from './roster.dto';
import { RosterService } from './roster.service';

const Month = () => Param('month', new MonthPipe());

/** ГРФ-05: черновик ведут управляющая и ассистент, утверждает и правит табель управляющая. */
@ApiTags('roster')
@ApiParam({ name: 'month', description: 'YYYY-MM' })
@Controller('rosters/:month')
export class RosterController {
  constructor(private readonly roster: RosterService) {}

  @Get()
  @RequirePermission('roster.edit')
  @ApiOkResponse({ type: RosterViewDto })
  view(@CurrentActor() actor: Actor, @Month() month: string): Promise<RosterViewDto> {
    return this.roster.view(actor, month);
  }

  @Post('changes')
  @HttpCode(200)
  @RequirePermission('roster.edit')
  @ApiOkResponse({ type: RosterChangedDto, description: 'После утверждения нужны право roster.manage и причина. Меняются все дни или ни один' })
  change(@CurrentActor() actor: Actor, @Month() month: string, @Body() dto: RosterChangeDto): Promise<RosterChangedDto> {
    return this.roster.change(actor, month, dto);
  }

  @Post('approve')
  @HttpCode(204)
  @RequirePermission('roster.manage')
  @ApiNoContentResponse({ description: 'График стал табелем, запись на месяц открыта. Возврата в черновик нет' })
  approve(@CurrentActor() actor: Actor, @Month() month: string, @Body() dto: ApproveRosterDto): Promise<void> {
    return this.roster.approve(actor, month, dto.version);
  }
}

@ApiTags('directories')
@Controller('directories/rooms')
export class RoomsController {
  constructor(private readonly roster: RosterService) {}

  @Get()
  @SignedIn()
  @ApiOkResponse({ type: [RoomDto] })
  list(@CurrentActor() actor: Actor): Promise<RoomDto[]> {
    return this.roster.rooms(actor);
  }
}
