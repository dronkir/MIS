import { describe, expect, it } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import { complexServices } from './catalog';
import { mockApi as api, setMockViewer } from './mockApi';

const agree = async (planId: string) => api.agreePlan(planId, (await api.plan(planId)).version);
const as = (role: RoleCode, name: string = role) => setMockViewer({ name, permissions: ROLE_PERMISSIONS[role], doctorId: 'd-orlova' });
const lebedev = 'a6'; // Лебедев, первичный, 12:00, Орлова

describe('Составные услуги «под ключ» (файл клиники 21.12)', () => {
  it('каталог: у каждой услуги есть состав, кроме тех, где клиника его не заполнила', () => {
    const empty = complexServices.filter((x) => (x.includes?.length ?? 0) === 0).map((x) => x.name);
    expect(complexServices).toHaveLength(40);
    // Пробелы в исходном файле — вынесены вопросами клинике.
    expect(empty).toEqual([
      'Удаление одного нижнего зуба мудрости «под ключ» ретинированный',
      'Временная коронка',
    ]);
  });

  it('в план добавляется одна позиция по цене услуги, состав — снимком', async () => {
    as('doctor', 'Орлова Т. А.');
    const pulpitis = complexServices.find((x) => x.name === 'Лечение пульпита одного моляра «под ключ»')!;
    const before = await api.plan('plan-12');
    await api.addPlanItem('plan-12', 'Этап 1. Терапия', pulpitis.id, '36');
    const after = await api.plan('plan-12');

    expect(after.items).toHaveLength(before.items.length + 1);
    const item = after.items.at(-1)!;
    expect(item).toMatchObject({ serviceId: pulpitis.id, name: pulpitis.name, priceKop: pulpitis.priceKop, tooth: '36' });
    expect(item.includes).toEqual(pulpitis.includes);
    // ПЛН-06: план подписан — новая позиция ждёт подписи изменения, остальной план в работе.
    expect(item.pendingSince).toBeDefined();
    expect(after.status).toBe('in_progress');

    // Правка состава в прейскуранте не меняет уже добавленную позицию.
    pulpitis.includes!.push('Новая строка прейскуранта');
    const again = await api.plan('plan-12');
    expect(again.items.at(-1)!.includes).not.toContain('Новая строка прейскуранта');
    pulpitis.includes!.pop();
  });

  it('в приёме начисляется одна строка за услугу; состав берёт сервер, а не клиент', async () => {
    as('admin');
    const a = await api.appointment(lebedev);
    await api.markDocument(a.patientId, 'contract', 'sign');
    await api.markDocument(a.patientId, 'pd_consent', 'sign');
    await api.setStatus(lebedev, 'arrived', a.version);
    as('doctor', 'Орлова Т. А.');
    await api.markDocument(a.patientId, 'ids_therapy', 'sign');
    const { planId } = await api.startVisit(lebedev, { kind: 'new', title: 'Консультация' });

    const consult = complexServices.find((x) => x.id === 'k-01')!;
    await api.addPlanItem(planId, '', consult.id, '', lebedev);
    await agree(planId);
    const item = (await api.plan(planId)).items.find((i) => i.serviceId === consult.id)!;
    const enc = await api.encounter(lebedev);
    await api.closeEncounter({
      appointmentId: lebedev,
      encounter: { ...enc.encounter, treatment: 'Осмотр', diagnoses: [{ code: 'Z01.2', name: 'Обследование' }] },
      services: [{ serviceId: consult.id, name: consult.name, qty: 1, priceKop: 1, source: 'plan', sourceNote: '', planItemId: item.id, includes: ['подделка с клиента'] }],
    });
    const closed = await api.encounter(lebedev);
    expect(closed.services).toHaveLength(1);
    expect(closed.services[0].priceKop).toBe(consult.priceKop);
    expect(closed.services[0].includes).toEqual(consult.includes);
  });
});
