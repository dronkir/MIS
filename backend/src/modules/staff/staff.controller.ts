import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, SignedIn } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import {
  AccessInputDto,
  CreatedEmployeeDto,
  CreateEmployeeDto,
  CreateUserDto,
  DoctorDto,
  EmployeeDto,
  EmployeeInputDto,
  IssuedPasswordDto,
  ReasonDto,
  StaffEventDto,
  UserDto,
} from './staff.dto';
import { StaffService } from './staff.service';

const Id = () => Param('id', new ParseUUIDPipe());
/** История на экране: последние изменения. Полный журнал — отдельный отчёт АДМ-03. */
const EVENTS_LIMIT = 500;

@ApiTags('staff')
@Controller('employees')
@RequirePermission('staff.manage')
export class EmployeesController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  @ApiOkResponse({ type: [EmployeeDto] })
  list(@CurrentActor() actor: Actor): Promise<EmployeeDto[]> {
    return this.staff.employees(actor);
  }

  @Get('events')
  @ApiOkResponse({ type: [StaffEventDto], description: 'История изменений сотрудников и входов, свежие сверху' })
  events(@CurrentActor() actor: Actor): Promise<StaffEventDto[]> {
    return this.staff.events(actor, EVENTS_LIMIT);
  }

  @Post()
  @ApiCreatedResponse({ type: CreatedEmployeeDto })
  create(@CurrentActor() actor: Actor, @Body() dto: CreateEmployeeDto): Promise<CreatedEmployeeDto> {
    return this.staff.createEmployee(actor, dto);
  }

  @Patch(':id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Карточка сохраняется целиком' })
  update(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: EmployeeInputDto): Promise<void> {
    return this.staff.updateEmployee(actor, id, dto);
  }

  @Post(':id/dismiss')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Вход заблокирован, сеансы закрыты, будущие смены врача сняты' })
  dismiss(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ReasonDto): Promise<void> {
    return this.staff.dismissEmployee(actor, id, dto.reason);
  }

  @Post(':id/rehire')
  @HttpCode(204)
  @ApiNoContentResponse()
  rehire(@CurrentActor() actor: Actor, @Id() id: string): Promise<void> {
    return this.staff.rehireEmployee(actor, id);
  }
}

@ApiTags('staff')
@Controller('users')
@RequirePermission('staff.manage')
export class UsersController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  @ApiOkResponse({ type: [UserDto] })
  list(@CurrentActor() actor: Actor): Promise<UserDto[]> {
    return this.staff.users(actor);
  }

  @Post()
  @ApiCreatedResponse({ type: IssuedPasswordDto })
  create(@CurrentActor() actor: Actor, @Body() dto: CreateUserDto): Promise<IssuedPasswordDto> {
    return this.staff.createUser(actor, dto);
  }

  @Patch(':id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Смена ролей закрывает сеансы пользователя' })
  update(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: AccessInputDto): Promise<void> {
    return this.staff.updateUser(actor, id, dto);
  }

  @Post(':id/reset-password')
  @HttpCode(200)
  @ApiOkResponse({ type: IssuedPasswordDto })
  resetPassword(@CurrentActor() actor: Actor, @Id() id: string): Promise<IssuedPasswordDto> {
    return this.staff.resetPassword(actor, id);
  }

  @Post(':id/block')
  @HttpCode(204)
  @ApiNoContentResponse()
  block(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ReasonDto): Promise<void> {
    return this.staff.blockUser(actor, id, dto.reason);
  }

  @Post(':id/unblock')
  @HttpCode(204)
  @ApiNoContentResponse()
  unblock(@CurrentActor() actor: Actor, @Id() id: string): Promise<void> {
    return this.staff.unblockUser(actor, id);
  }
}

@ApiTags('directories')
@Controller('directories/doctors')
export class DoctorsController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  @SignedIn()
  @ApiOkResponse({ type: [DoctorDto], description: 'Без телефонов и почты' })
  list(@CurrentActor() actor: Actor): Promise<DoctorDto[]> {
    return this.staff.doctors(actor);
  }
}
