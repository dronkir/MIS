import { beforeEach, describe, expect, it } from 'vitest';
import { startGate } from '../../domain/consents';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import { DEMO_TODAY } from './fixtures';
import { mockApi as api, setMockViewer } from './mockApi';

const as = (role: RoleCode, doctorId = 'd-orlova') => setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role], doctorId });
const visitOf = async (patientId: string) => (await api.doctorDay('d-orlova', DEMO_TODAY)).find((v) => v.patientId === patientId)!;

describe('Врач не видит контактов пациента', () => {
  it('телефон и почта не приходят, ФИО, возраст и предупреждения остаются', async () => {
    as('doctor');
    const { patient, emailHint } = await api.patientSummary('p-smirnova');
    expect(patient).toMatchObject({ phone: '', lastName: 'Смирнова' });
    expect(patient.email).toBeUndefined();
    expect(patient.birthDate).toBeTruthy();
    expect(patient.medicalAlerts.length).toBeGreaterThan(0);
    if (emailHint) expect(emailHint).toContain('•••');
    expect((await visitOf('p-sokolov')).patientPhone).toBe('');
    expect((await api.searchPatients('')).every((p) => p.phone === '')).toBe(true);
    await expect(api.updatePatient('p-smirnova', { phone: '1' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('manager');
    const phone = (await api.patientSummary('p-smirnova')).patient.phone;
    expect(phone).not.toBe('');
    as('doctor');
    // По цифрам телефона врач пациента тоже не найдёт.
    expect(await api.searchPatients(phone.replace(/\D/g, '').slice(-7))).toEqual([]);
  });
});

describe('ИДС на первичный осмотр', () => {
  beforeEach(() => as('doctor'));
  it('нужно на первом визите вместе с ИДС на лечение', async () => {
    const { patient } = await api.patientSummary('p-lebedev');
    const keys = (first: boolean) => startGate(patient, [{ idsKind: 'endo' }], first).map((g) => g.key);
    expect(keys(true)).toContain('ids_exam');
    expect(keys(false)).not.toContain('ids_exam');
    expect(startGate(patient, [{ idsKind: 'therapy', consultation: true }]).at(-1)?.key).toBe('ids_exam');
    await api.markDocument('p-lebedev', 'ids_exam', 'sign');
    const signed = (await api.patientSummary('p-lebedev')).patient;
    expect(startGate(signed, [{ idsKind: 'therapy', consultation: true }], true).at(-1)?.ok).toBe(true);
    expect(startGate(signed, [{ idsKind: 'therapy' }]).at(-1)?.ok).toBe(false);
  });
});

describe('Передача плана другому врачу', () => {
  it('только управляющая, с причиной; новый врач может начать по нему приём, подписанная смета остаётся за прежним', async () => {
    as('doctor');
    await expect(api.transferPlan('plan-14', 'd-orlova', 'Врач заболел')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('manager');
    await expect(api.transferPlan('plan-14', 'd-orlova', ' ')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.transferPlan('plan-14', 'd-belov', 'Врач заболел')).rejects.toMatchObject({ code: 'VALIDATION' });
    const before = await api.plan('plan-12');
    await api.transferPlan('plan-12', 'd-belov', 'Врач заболел');
    expect(await api.plan('plan-12')).toEqual({ ...before, doctorId: 'd-belov' });
    expect((await api.timeline('p-smirnova')).filter((e) => e.type === 'plan').every((e) => e.who.startsWith('Орлова'))).toBe(true);
    await api.transferPlan('plan-12', 'd-orlova', 'Врач вернулся');
  });
});

describe('План лечения', () => {
  beforeEach(() => as('doctor'));

  it('начать приём по плану другого врача нельзя', async () => {
    const v = await visitOf('p-sokolov');
    await expect(api.startVisit(v.id, { kind: 'plan', planId: 'plan-14' })).rejects.toMatchObject({ code: 'NOT_TREATING_DOCTOR' });
  });

  it('шаблон: услуги повторяются на каждый зуб, без зубов не применяется; неподписанное можно убрать', async () => {
    const before = (await api.plan('plan-13')).items.length;
    await expect(api.applyPlanTemplate('plan-13', 'pt-1', [])).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await api.applyPlanTemplate('plan-13', 'pt-1', [36, 37])).toEqual({ added: 4, skipped: [] });
    const plan = await api.plan('plan-13');
    const added = plan.items.slice(before);
    expect(added.map((i) => i.tooth)).toEqual(['36', '37', '36', '37']);
    for (const i of added) await api.removePlanItem('plan-13', i.id);
    expect((await api.plan('plan-13')).items).toHaveLength(before);
    await expect(api.removePlanItem('plan-13', 'pi-13-1')).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('шаблон сохраняется без повторов и виден только автору', async () => {
    await api.savePlanTemplate('Моё лечение', 'plan-13');
    const mine = (await api.planTemplates()).find((t) => t.title === 'Моё лечение')!;
    expect(mine.items.map((i) => [i.serviceId, i.perTooth])).toEqual([['k-10', true], ['k-05', true]]);
    await expect(api.savePlanTemplate(' моё лечение ', 'plan-13')).rejects.toMatchObject({ code: 'VALIDATION' });
    as('doctor', 'd-belov');
    expect(await api.planTemplates()).toEqual([]);
  });

  it('смета на почту: без адреса просит его и сохраняет в карточку, устаревшую не отправляет', async () => {
    const { version } = await api.plan('plan-13');
    await expect(api.sendPlan('plan-13', version - 1)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(api.sendPlan('plan-13', version)).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.sendPlan('plan-13', version, 'sokolov@example.com');
    expect((await api.patientSummary('p-sokolov')).emailHint).toBe('s•••@example.com');
  });
});

describe('Отложить приём', () => {
  it('отложенный приём не закрывается, пока его не продолжили', async () => {
    as('doctor');
    const v = await visitOf('p-sokolov');
    await expect(api.postponeVisit(v.id)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await api.startVisit(v.id, { kind: 'plan', planId: 'plan-13' });
    await api.postponeVisit(v.id);
    expect(await visitOf('p-sokolov')).toMatchObject({ status: 'in_chair', postponedAt: expect.any(String) });
    const { encounter } = await api.encounter(v.id);
    await expect(api.billEncounter({ appointmentId: v.id, services: [] })).rejects.toMatchObject({ message: expect.stringContaining('отложен') });
    await expect(api.closeEncounter({ appointmentId: v.id, encounter, services: [] })).rejects.toMatchObject({ message: expect.stringContaining('отложен') });
    await api.resumeVisit(v.id);
    expect((await visitOf('p-sokolov')).postponedAt).toBeUndefined();
  });
});
