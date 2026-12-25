import { Injectable } from '@nestjs/common';
import type { Db, Trx } from '../../db/database';
import { LedgerService, type RenderedMoney } from '../billing/ledger.service';
import type { PaymentState } from '../schedule/schedule.dto';
import { formatTeeth } from './teeth';
import type { RenderedServiceDto } from './treatment.dto';

export interface EncounterFacts {
  emergencyReason?: string;
  treatmentDeclinedAt?: string;
  services: RenderedServiceDto[];
  payment: PaymentState;
  /** Остаток за визит, в том числе переведённый в долг. */
  dueKop: number;
}

/** Что произошло на визите: для сетки, «К оплате» и отчётов. Не зависит от «Записи». */
@Injectable()
export class EncounterReader {
  constructor(private readonly ledger: LedgerService) {}

  /** По id визита. Визита нет в ответе — приём не начинали. */
  async facts(db: Db | Trx, appointmentIds: string[]): Promise<Map<string, EncounterFacts>> {
    if (appointmentIds.length === 0) return new Map();
    const encounters = await db.selectFrom('encounter').select(['appointment_id', 'emergency_reason', 'treatment_declined_at']).where('appointment_id', 'in', appointmentIds).execute();
    const { services, money } = await this.rendered(db, appointmentIds);
    return new Map(
      encounters.map((e) => {
        const own = services.filter((s) => s.appointmentId === e.appointment_id);
        return [
          e.appointment_id,
          { emergencyReason: e.emergency_reason ?? undefined, treatmentDeclinedAt: e.treatment_declined_at?.toISOString(), services: own, ...paymentOf(own.map((s) => money.get(s.id)!)) },
        ];
      }),
    );
  }

  private async rendered(db: Db | Trx, appointmentIds: string[]): Promise<{ services: RenderedServiceDto[]; money: Map<string, RenderedMoney> }> {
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
    const money = await this.paid(db, rows.map((r) => r.id));
    const services = rows.map((r) => ({
      id: r.id,
      appointmentId: r.appointment_id,
      patientId: r.patient_id,
      serviceId: r.service_id,
      planItemId: r.plan_item_id,
      name: r.name,
      tooth: formatTeeth(r.teeth) || undefined,
      qty: r.quantity,
      priceKop: r.unit_price_kop,
      discountKop: money.get(r.id)!.discountKop,
      source: 'plan' as const,
      sourceNote: `Из плана № ${r.number}, по цене плана`,
      includes: r.includes,
      renderedAt: r.rendered_at.toISOString(),
      paidKop: money.get(r.id)!.paidKop,
    }));
    return { services, money };
  }

  /** Оплачено по оказанным услугам, с учётом скидок и возвратов. */
  paid(db: Db | Trx, renderedIds: string[]): Promise<Map<string, RenderedMoney>> {
    return this.ledger.rendered(db, renderedIds);
  }
}

function paymentOf(services: RenderedMoney[]): { payment: PaymentState; dueKop: number } {
  const total = services.reduce((s, x) => s + x.totalKop, 0);
  const paid = services.reduce((s, x) => s + x.paidKop, 0);
  const owed = services.some((x) => x.credited && x.paidKop < x.totalKop);
  const payment = services.length === 0 ? 'none' : paid >= total ? 'paid' : owed ? 'credited' : paid > 0 ? 'partial' : 'unpaid';
  return { payment, dueKop: total - paid };
}
