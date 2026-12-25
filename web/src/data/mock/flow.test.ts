import { describe, expect, it } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import { mockApi as api, setMockViewer } from './mockApi';

const agree = async (planId: string) => api.agreePlan(planId, (await api.plan(planId)).version);
const as = (role: RoleCode, name: string = role) => setMockViewer({ name, permissions: ROLE_PERMISSIONS[role], doctorId: 'd-orlova' });
const lebedev = 'a6'; // Лебедев, первичный, 12:00, Орлова

describe('Сквозной сценарий первичного пациента (сценарий приёмки № 2)', () => {
  it('приход → ИДС у врача → приём → оплата', async () => {
    as('admin');
    const before = await api.appointment(lebedev);
    expect(before.firstVisit).toBe(true);
    expect(before.adminDocsReady).toBe(false);

    // Администратор не может отметить ИДС: его подписывают у врача.
    await expect(api.markDocument(before.patientId, 'ids_therapy', 'sign')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    await api.markDocument(before.patientId, 'contract', 'sign');
    await api.markDocument(before.patientId, 'pd_consent', 'sign');
    await api.setStatus(lebedev, 'arrived', before.version);

    // Администратор не ставит «В кресле».
    await expect(api.startVisit(lebedev, { kind: 'new', title: 'Консультация' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    as('doctor', 'Орлова Т. А.');
    await expect(api.startVisit(lebedev, { kind: 'new', title: 'Консультация' })).rejects.toMatchObject({ code: 'CONSENTS_MISSING' });
    await api.markDocument(before.patientId, 'ids_therapy', 'sign');
    const { planId } = await api.startVisit(lebedev, { kind: 'new', title: 'Консультация' });
    // ПЛН-06: консультация из записи уже в плане; оказать её можно после подписи пациента.
    await agree(planId);
    const consultItem = (await api.plan(planId)).items[0];

    const enc = await api.encounter(lebedev);
    await expect(
      api.closeEncounter({ appointmentId: lebedev, encounter: enc.encounter, services: [] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.closeEncounter({
      appointmentId: lebedev,
      encounter: { ...enc.encounter, treatment: 'Осмотр', diagnoses: [{ code: 'Z01.2', name: 'Обследование' }] },
      services: [{ serviceId: 's-consult', name: 'Консультация и осмотр', qty: 1, priceKop: 150_000, source: 'plan', sourceNote: '', planItemId: consultItem.id }],
    });

    as('admin');
    const queue = await api.toPay();
    expect(queue.map((q) => q.appointmentId)).toContain(lebedev);

    const receipts = await api.pay({ appointmentId: lebedev, expectedDueKop: 150_000, tenders: [{ kind: 'cash', amountKop: 150_000 }], idempotencyKey: 'k1' });
    expect(receipts[0].lines[0].attribute).toBe('Полный расчёт');
    // Повтор с тем же ключом не создаёт вторую оплату.
    const again = await api.pay({ appointmentId: lebedev, expectedDueKop: 150_000, tenders: [{ kind: 'cash', amountKop: 150_000 }], idempotencyKey: 'k1' });
    expect(again[0].id).toBe(receipts[0].id);
    expect((await api.toPay()).map((q) => q.appointmentId)).not.toContain(lebedev);
  });

  it('администратор не получает текст медпредупреждений', async () => {
    as('admin');
    const s = await api.patientSummary('p-smirnova');
    expect(s.hasMedicalAlert).toBe(true);
    expect(s.patient.medicalAlerts).toEqual([]);
    as('doctor');
    expect((await api.patientSummary('p-smirnova')).patient.medicalAlerts).toContain('Аллергия на анестетик: лидокаин');
  });

  it('устаревшая версия записи отклоняется (оптимистическая блокировка)', async () => {
    as('admin');
    const a = (await api.day('2027-02-08')).appointments.find((x) => x.status === 'booked')!;
    await api.setStatus(a.id, 'confirmed', a.version);
    await expect(api.setStatus(a.id, 'arrived', a.version)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('TL-1: врач не может вести приём другого врача', async () => {
    as('doctor', 'Орлова Т. А.');
    // a16 — Павлов в кресле у Жуковой.
    const enc = await api.encounter('a16');
    await expect(api.saveDraft('a16', enc.encounter)).rejects.toMatchObject({ code: 'NOT_TREATING_DOCTOR' });
    await expect(
      api.closeEncounter({ appointmentId: 'a16', encounter: { ...enc.encounter, diagnoses: [{ code: 'Z01.2', name: 'x' }] }, services: [] }),
    ).rejects.toMatchObject({ code: 'NOT_TREATING_DOCTOR' });
  });

  it('БА-2: перенос без причины не принимается, с причиной попадает в историю', async () => {
    as('admin');
    const a = await api.appointment('a10'); // Фёдоров, 17:15
    await expect(api.reschedule('a10', a.roomId, '2027-02-09T17:15:00+03:00', 45, a.version, '')).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.reschedule('a10', a.roomId, '2027-02-09T17:15:00+03:00', 45, a.version, 'Просьба пациента');
    const tl = await api.timeline(a.patientId);
    expect(tl.some((e) => e.text.includes('Перенесён') && e.text.includes('просьба пациента'))).toBe(true);
  });

  it('БА-4: «Позвонить» показывает только наступившие сроки', async () => {
    as('admin');
    const recalls = await api.recalls();
    expect(recalls.every((r) => r.dueDate <= '2027-02-08')).toBe(true);
  });
});
