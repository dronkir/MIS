import { beforeEach, describe, expect, it } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import { defaultPick } from '../../features/doctor-day/TreatmentChoice';
import type { PlanBrief } from '../contract';
import { DEMO_TODAY } from './fixtures';
import { mockApi as api, setMockViewer } from './mockApi';

const agree = async (planId: string) => api.agreePlan(planId, (await api.plan(planId)).version);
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

  it('в рамках лечения: оказать можно только подписанные позиции плана; сверх плана — через подпись изменения', async () => {
    const v = await sokolovVisit();
    const r = await api.startVisit(v.id, { kind: 'plan', planId: 'plan-13' });
    expect(r).toEqual({ planId: 'plan-13', next: 'visit' });

    const enc = await api.encounter(v.id);
    expect(enc.plan?.number).toBe(13);
    const item = enc.plan!.items.find((i) => i.id === 'pi-13-1')!;
    const encounter = { ...enc.encounter, treatment: 'Эндо', diagnoses: [{ code: 'K04.0', name: 'Пульпит', tooth: '26' }] };
    const fromPlan = { serviceId: item.serviceId, name: item.name, tooth: '26', qty: 1, priceKop: 1, source: 'plan' as const, sourceNote: '', planItemId: item.id };
    const anest = { serviceId: 's-anest', name: 'Анестезия (артикаин)', qty: 1, priceKop: 160_000, source: 'pricelist' as const, sourceNote: '' };

    // Позиция чужого плана и услуга не из плана не принимаются.
    await expect(api.closeEncounter({ appointmentId: v.id, encounter, services: [{ ...fromPlan, planItemId: 'pi-1' }] })).rejects.toMatchObject({ code: 'NOT_IN_PLAN' });
    await expect(api.closeEncounter({ appointmentId: v.id, encounter, services: [fromPlan, anest] })).rejects.toMatchObject({ code: 'NOT_IN_PLAN' });

    // Быстрое изменение плана в приёме: позиция ждёт подписи, остальной план работает.
    await api.addPlanItem('plan-13', 'Этап 1. Эндодонтия', 's-anest', '26', v.id);
    let plan = await api.plan('plan-13');
    const extra = plan.items.find((i) => i.serviceId === 's-anest')!;
    expect(extra.pendingSince).toBeDefined();
    expect(extra.addedOnVisit?.appointmentId).toBe(v.id);
    expect(plan.status).toBe('agreed');
    await expect(api.closeEncounter({ appointmentId: v.id, encounter, services: [fromPlan, { ...anest, planItemId: extra.id }] })).rejects.toMatchObject({ code: 'PLAN_NOT_AGREED' });

    await agree('plan-13');
    await api.closeEncounter({ appointmentId: v.id, encounter, services: [fromPlan, { ...anest, planItemId: extra.id }] });

    plan = await api.plan('plan-13');
    expect(plan.status).toBe('in_progress');
    const doneExtra = plan.items.find((i) => i.id === extra.id)!;
    expect(doneExtra.state).toBe('done');
    expect(doneExtra.pendingSince).toBeUndefined();
    const closed = await api.encounter(v.id);
    // Цена — из плана, а не из запроса клиента.
    expect(closed.services.find((x) => x.planItemId === item.id)?.priceKop).toBe(item.priceKop);
    // Формула приёма — снимок текущей формулы, в приёме не правится.
    expect(closed.charts.some((c) => c.appointmentId === v.id)).toBe(true);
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
    await agree(r.planId);
    expect((await api.plan(r.planId)).status).toBe('agreed');
    expect((await api.encounter(lebedev)).plan?.id).toBe(r.planId);
  });
});

describe('ПЛН-03: подписанная смета', () => {
  it('хранится снимком; изменение — новая версия, прежняя не меняется', async () => {
    as('doctor', 'Орлова Т. А.');
    const before = await api.signedEstimate('plan-12', 1);
    expect(before.totalKop).toBe((await api.plan('plan-12')).signed[0].totalKop);
    await api.addPlanItem('plan-12', 'Этап 1. Терапия', 's-caries', '36');
    await agree('plan-12');
    const plan = await api.plan('plan-12');
    expect(plan.signed.map((v) => v.totalKop - before.totalKop)).toEqual([0, 550_000]);
    expect(await api.signedEstimate('plan-12', 1)).toEqual(before);
    await expect(api.signedEstimate('plan-12', 3)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('план изменился после печати: подпись не записывается', async () => {
    as('doctor', 'Орлова Т. А.');
    await api.addPlanItem('plan-12', 'Этап 1. Терапия', 's-hyg', '');
    const { version } = await api.plan('plan-12');
    await api.addPlanItem('plan-12', 'Этап 1. Терапия', 's-implant', '36');
    await expect(api.agreePlan('plan-12', version)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await agree('plan-12');
  });
});

describe('ПЛН-05: острая боль', () => {
  it('острая боль: пустой план, услуга — через быстрое изменение и подпись пациента', async () => {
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
    const encounter = { ...enc.encounter, treatment: 'Вскрытие полости', diagnoses: [{ code: 'K04.0', name: 'Пульпит', tooth: '11' }] };
    await api.addPlanItem(r.planId, '', 's-anest', '11', 'a7');
    const item = (await api.plan(r.planId)).items[0];
    expect(item.stage).toBe('Неотложная помощь');
    const svc = { serviceId: 's-anest', name: item.name, qty: 1, priceKop: item.priceKop, source: 'plan' as const, sourceNote: '', planItemId: item.id };
    await expect(api.closeEncounter({ appointmentId: 'a7', encounter, services: [svc] })).rejects.toMatchObject({ code: 'PLAN_NOT_AGREED' });
    await agree(r.planId);
    await api.closeEncounter({ appointmentId: 'a7', encounter, services: [svc] });
    expect((await api.plan(r.planId)).items[0].state).toBe('done');
  });
});

describe('ЗФ-05: формула заполняется в плане', () => {
  it('сохраняется снимком плана; в идущем приёме — снимком приёма', async () => {
    as('doctor', 'Орлова Т. А.');
    await api.saveChart({ patientId: 'p-smirnova', planId: 'plan-12', teeth: { 46: 'Pt', 26: 'C', 36: 'I' } });
    const charts = await api.chartsOf('p-smirnova');
    expect(charts[0]).toMatchObject({ planId: 'plan-12', teeth: { 36: 'I' } });
    expect(charts[0].appointmentId).toBeUndefined();
    await expect(api.saveChart({ patientId: 'p-sokolov', planId: 'plan-12', teeth: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    as('admin');
    await expect(api.saveChart({ patientId: 'p-smirnova', planId: 'plan-12', teeth: {} })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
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

describe('ПЛН-07: продолжить без лечения', () => {
  it('отказ от лечения: консультация без подписи, лечение — ошибка, план не подписан', async () => {
    as('admin');
    setMockViewer({ name: 'Белов С. И.', permissions: ROLE_PERMISSIONS.doctor, doctorId: 'd-belov' });
    const fedorovId = (await api.doctorDay('d-belov', DEMO_TODAY)).find((v) => v.patientId === 'p-fedorov')!.id; // консультация ортопеда
    as('admin');
    const appt = await api.appointment(fedorovId);
    await api.markDocument(appt.patientId, 'contract', 'sign');
    await api.markDocument(appt.patientId, 'pd_consent', 'sign');
    await api.setStatus(appt.id, 'arrived', appt.version);
    setMockViewer({ name: 'Белов С. И.', permissions: ROLE_PERMISSIONS.doctor, doctorId: 'd-belov' });
    await api.markDocument(appt.patientId, 'ids_therapy', 'sign');
    const { planId } = await api.startVisit(appt.id, { kind: 'new', title: 'Протезирование' });
    await api.addPlanItem(planId, 'Этап 1', 'k-05', '36');
    const plan = await api.plan(planId);
    const consult = plan.items.find((i) => i.serviceId === 's-consult-ortho')!;
    const caries = plan.items.find((i) => i.serviceId === 'k-05')!;
    const enc = await api.encounter(appt.id);
    const encounter = { ...enc.encounter, treatment: 'Осмотр', diagnoses: [{ code: 'Z01.2', name: 'Обследование' }] };
    const asService = (i: typeof consult) => ({ serviceId: i.serviceId, name: i.name, qty: 1, priceKop: i.priceKop, source: 'plan' as const, sourceNote: '', planItemId: i.id });

    // Без подписи и без отказа — даже консультацию нельзя.
    await expect(api.closeEncounter({ appointmentId: appt.id, encounter, services: [asService(consult)] })).rejects.toMatchObject({ code: 'PLAN_NOT_AGREED' });

    await api.declineTreatment(appt.id);
    await expect(api.closeEncounter({ appointmentId: appt.id, encounter, services: [asService(consult), asService(caries)] })).rejects.toMatchObject({ code: 'TREATMENT_DECLINED' });
    await api.closeEncounter({ appointmentId: appt.id, encounter, services: [asService(consult)] });

    const after = await api.plan(planId);
    expect(after.agreedAt).toBeUndefined();
    expect(after.items.find((i) => i.id === consult.id)!.state).toBe('done');
    expect(after.items.find((i) => i.id === caries.id)!.state).toBe('planned');
  });
});

describe('Решение 22.12: ассистент ничего не меняет', () => {
  it('не начинает приём, не правит план, формулу, ИДС и дневник', async () => {
    setMockViewer({ name: 'Ассистент', permissions: ROLE_PERMISSIONS.assistant, doctorId: 'd-orlova' });
    await expect(api.startVisit('a6', { kind: 'new', title: 'Консультация' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.addPlanItem('plan-12', 'Этап 1. Терапия', 's-caries', '36')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(agree('plan-12')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.saveChart({ patientId: 'p-smirnova', planId: 'plan-12', teeth: {} })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.markDocument('p-smirnova', 'ids_surgery', 'sign')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.declineTreatment('a6')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});
