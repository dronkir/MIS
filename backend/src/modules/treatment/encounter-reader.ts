import { Injectable } from '@nestjs/common';
import type { Db, Trx } from '../../db/database';
import { formatTeeth } from './teeth';
import type { RenderedServiceDto } from './treatment.dto';

export interface EncounterFacts {
  emergencyReason?: string;
  treatmentDeclinedAt?: string;
  services: RenderedServiceDto[];
}

/** Что произошло на визите: для сетки, «К оплате» и отчётов. Не зависит от «Записи». */
@Injectable()
export class EncounterReader {
  /** По id визита. Визита нет в ответе — приём не начинали. */
  async facts(db: Db | Trx, appointmentIds: string[]): Promise<Map<string, EncounterFacts>> {
    if (appointmentIds.length === 0) return new Map();
    const encounters = await db.selectFrom('encounter').select(['appointment_id', 'emergency_reason', 'treatment_declined_at']).where('appointment_id', 'in', appointmentIds).execute();
    const services = await this.rendered(db, appointmentIds);
    return new Map(
      encounters.map((e) => [
        e.appointment_id,
        {
          emergencyReason: e.emergency_reason ?? undefined,
          treatmentDeclinedAt: e.treatment_declined_at?.toISOString(),
          services: services.filter((s) => s.appointmentId === e.appointment_id),
        },
      ]),
    );
  }

  private async rendered(db: Db | Trx, appointmentIds: string[]): Promise<RenderedServiceDto[]> {
    const rows = await db
      .selectFrom('rendered_service as r')
      .innerJoin('encounter as e', 'e.id', 'r.encounter_id')
      .innerJoin('treatment_plan_item as i', 'i.id', 'r.plan_item_id')
      .innerJoin('treatment_plan as p', 'p.id', 'r.plan_id')
      .select(['r.id', 'r.patient_id', 'r.service_id', 'r.plan_item_id', 'r.quantity', 'r.unit_price_kop', 'r.rendered_at', 'e.appointment_id', 'i.name', 'i.teeth', 'i.includes', 'p.number'])
      .where('e.appointment_id', 'in', appointmentIds)
      .where('r.cancelled_at', 'is', null)
      .orderBy('i.seq')
      .execute();
    const paid = await this.paid(db, rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      appointmentId: r.appointment_id,
      patientId: r.patient_id,
      serviceId: r.service_id,
      planItemId: r.plan_item_id,
      name: r.name,
      tooth: formatTeeth(r.teeth) || undefined,
      qty: r.quantity,
      priceKop: r.unit_price_kop,
      source: 'plan',
      sourceNote: `Из плана № ${r.number}, по цене плана`,
      includes: r.includes,
      renderedAt: r.rendered_at.toISOString(),
      paidKop: paid.get(r.id) ?? 0,
    }));
  }

  /** Оплачено по оказанным услугам. Оплат на сервере ещё нет: расчёт добавляет «Касса», и он сразу виден в плане и приёме. */
  async paid(_db: Db | Trx, _renderedIds: string[]): Promise<Map<string, number>> {
    return new Map();
  }
}
