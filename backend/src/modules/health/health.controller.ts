import { Controller, Get, HttpStatus } from '@nestjs/common';
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { sql } from 'kysely';
import { ApiException } from '../../common/errors';
import { type Db, InjectDb } from '../../db/database';
import { Public } from '../auth/access';

@ApiTags('system')
@Controller('health')
export class HealthController {
  constructor(@InjectDb() private readonly db: Db) {}

  @Get()
  @Public()
  @ApiOkResponse({ description: 'Сервис жив, БД отвечает' })
  @ApiServiceUnavailableResponse({ description: 'БД недоступна' })
  async check(): Promise<{ status: 'ok'; time: string }> {
    try {
      await sql`SELECT 1`.execute(this.db);
    } catch {
      throw new ApiException('DB_UNAVAILABLE', 'База данных недоступна.', HttpStatus.SERVICE_UNAVAILABLE);
    }
    return { status: 'ok', time: new Date().toISOString() };
  }
}
