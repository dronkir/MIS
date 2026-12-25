import { Injectable } from '@nestjs/common';
import type { Actor } from '../auth/actor';
import type { TimelineEventDto } from './patients.dto';

export type TimelineSource = (actor: Actor, patientId: string) => Promise<TimelineEventDto[]>;

/**
 * История карточки (ПАЦ-06) собирается из событий разных блоков. Блок добавляет свои в onModuleInit,
 * поэтому «Пациентам» не нужно зависеть от записи, планов и кассы.
 */
@Injectable()
export class TimelineSources {
  private readonly sources: TimelineSource[] = [];

  add(source: TimelineSource): void {
    this.sources.push(source);
  }

  async events(actor: Actor, patientId: string): Promise<TimelineEventDto[]> {
    return (await Promise.all(this.sources.map((s) => s(actor, patientId)))).flat();
  }
}
