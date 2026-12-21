import { beforeEach, describe, expect, it } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import { defaultPick } from '../../features/doctor-day/TreatmentChoice';
import type { PlanBrief } from '../contract';
import { DEMO_TODAY } from './fixtures';
import { mockApi as api, setMockViewer } from './mockApi';

const as = (role: RoleCode, name: string = role) => setMockViewer({ name, permissions: ROLE_PERMISSIONS[role], doctorId: 'd-orlova' });
const lebedev = 'a6'; // первичный, консультация 12:00, Орлова

async function sokolovVisit() {
  const day = await api.doctorDay('d-orlova', DEMO_TODAY);
  return day.find((v) => v.patientId === 'p-sokolov')!;
}

async function lebedevArrived() {
  as('admin');
  const a = await api.appointment(lebedev);
  await api.markDocument(a.patientId, 'contract', 'sign');
  await api.markDocument(a.patientId, 'pd_consent', 'sign');
  await api.setStatus(lebedev, 'arrived', a.version);
  as('doctor', 'Орлова Т. А.');
  await api.markDocument(a.patientId, 'ids_therapy', 'sign');
}

describe('ПЛН-05: приём начинается с выбора лечения', () => {
  beforeEach(() => as('doctor', 'Орлова Т. А.'));

  it('у пациента может быть несколько незавершённых лечений', async () => {
    const s = await api.patientSummary('p-sokolov');
    expect(s.activePlans.map((p) => p.title)).toEqual(['Протезирование 16', 'Лечение 26']);
  });

  it('нельзя выбрать план другого пациента', async () => {
    const v = await sokolovVisit();
    await expect(api.startVisit(v.id, { kind: 'plan', planId: 'plan-12' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('новое лечение требует названия', async () => {
    const v = await sokolovVisit();
    await expect(api.startVisit(v.id, { kind: 'new', title: ' ' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('в рамках лечения: сразу приём, услуги из плана, сверх плана — позицией этого плана', async () => {
    const v = await sokolovVisit();
    const r = await api.startVisit(v.id, { kind: 'plan', planId: 'plan-13' });
    expect(r).toEqual({ planId: 'plan-13', next: 'visit' });

    const enc = await api.encounter(v.id);
    expect(enc.plan?.number).toBe(13);
    const item = enc.plan!.items.find((i) => i.id === 'pi-13-1')!;

    // Услуга из чужого плана не принимается.
    await expect(
      api.closeEncounter({
        appointmentId: v.id,
        encounter: { ...enc.encounter, treatment: 'Эндо', diagnoses: [{ code: 'K04.0', name: 'Пульпит', tooth: '26' }] },
        services: [{ serviceId: 's-endo1', name: 'x', qty: 1, priceKop: 1, source: 'plan', sourceNote: '', planItemId: 'pi-1' }],
        teeth: {},
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    await api.closeEncounter({
      appointmentId: v.id,
      encounter: { ...enc.encounter, treatment: 'Эндо', diagnoses: [{ code: 'K04.0', name: 'Пульпит', tooth: '26' }] },
      services: [
        { serviceId: item.serviceId, name: item.name, tooth: '26', qty: 1, priceKop: item.priceKop, source: 'plan', sourceNote: '', planItemId: item.id },
        { serviceId: 's-anest', name: 'Анестезия (артикаин)', qty: 1, priceKop: 160_000, source: 'pricelist', sourceNote: '' },
      ],
      teeth: {},
    });

    const plan = await api.plan('plan-13');
    expect(plan.status).toBe('in_progress');
    const extra = plan.items.find((i) => i.serviceId === 's-anest')!;
    expect(extra.state).toBe('done');
    expect(extra.stage).toBe('Добавлено на приёме');
    expect(extra.addedOnVisit?.appointmentId).toBe(v.id);
    const closed = await api.encounter(v.id);
    expect(closed.services.every((x) => x.planItemId)).toBe(true);
  });

  it('новое лечение: первый шаг — план из услуг записи, затем согласование', async () => {
    await lebedevArrived();
    const r = await api.startVisit(lebedev, { kind: 'new', title: 'Обследование и план' });
    expect(r.next).toBe('plan');
    const plan = await api.plan(r.planId);
    expect(plan).toMatchObject({ title: 'Обследование и план', status: 'draft', doctorId: 'd-orlova' });
    expect(plan.items.map((i) => i.serviceId)).toEqual(['s-consult']);

    await api.addPlanStage(r.planId, 'Этап 2. Терапия');
    await api.addPlanItem(r.planId, 'Этап 2. Терапия', 's-caries', '36');
    await api.agreePlan(r.planId);
    expect((await api.plan(r.planId)).status).toBe('agreed');
    expect((await api.encounter(lebedev)).plan?.id).toBe(r.planId);
  });
});

describe('ПЛН-05: острая боль', () => {
  it('помощь сразу, план собирается из оказанного без пометки «сверх сметы»', async () => {
    as('admin');
    const a = await api.appointment('a7'); // Волкова, 12:30
    await api.markDocument(a.patientId, 'contract', 'sign');
    await api.markDocument(a.patientId, 'pd_consent', 'sign');
    await api.setStatus('a7', 'arrived', a.version);
    as('doctor', 'Орлова Т. А.');
    const r = await api.startVisit('a7', { kind: 'new', title: 'Острая боль 11', urgent: true });
    expect(r.next).toBe('visit');
    expect((await api.plan(r.planId)).items).toHaveLength(0);

    const enc = await api.encounter('a7');
    await api.closeEncounter({
      appointmentId: 'a7',
      encounter: { ...enc.encounter, treatment: 'Вскрытие полости', diagnoses: [{ code: 'K04.0', name: 'Пульпит', tooth: '11' }] },
      services: [{ serviceId: 's-anest', name: 'Анестезия (артикаин)', qty: 1, priceKop: 160_000, source: 'pricelist', sourceNote: '' }],
      teeth: {},
    });
    const plan = await api.plan(r.planId);
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]).toMatchObject({ stage: 'Неотложная помощь', state: 'done' });
    expect(plan.items[0].addedOnVisit).toBeUndefined();
  });
});

describe('ПЛН-05: какой вариант предложить по умолчанию', () => {
  const brief = (id: string, doctorId = 'd-orlova'): PlanBrief => ({ id, number: 1, title: id, doctorId, status: 'agreed', doneCount: 0, itemCount: 1, totalKop: 0, paidKop: 0 });

  it('запись привязана к плану — он', () => {
    expect(defaultPick([brief('p1'), brief('p2')], 'p2', 'd-orlova')).toEqual({ kind: 'plan', planId: 'p2' });
  });
  it('планов нет — новое лечение', () => {
    expect(defaultPick([], undefined, 'd-orlova')).toEqual({ kind: 'new' });
  });
  it('один свой план — он', () => {
    expect(defaultPick([brief('p1')], undefined, 'd-orlova')).toEqual({ kind: 'plan', planId: 'p1' });
  });
  it('несколько планов или чужой — явный выбор врача', () => {
    expect(defaultPick([brief('p1'), brief('p2')], undefined, 'd-orlova')).toBeUndefined();
    expect(defaultPick([brief('p1', 'd-belov')], undefined, 'd-orlova')).toBeUndefined();
  });
});
