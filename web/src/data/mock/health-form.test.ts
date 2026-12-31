import { describe, expect, it } from 'vitest';
import { formWith } from '../../domain/healthForm';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import { mockApi as api, setMockViewer } from './mockApi';

const as = (role: RoleCode, name: string = role) => setMockViewer({ name, permissions: ROLE_PERMISSIONS[role], doctorId: 'd-orlova' });
const meta = { filledAt: '', source: 'doctor' as const, filledBy: '' };

describe('Анкета здоровья (решение 21.12)', () => {
  it('администратор не видит ответов и не может заполнить анкету, ассистент тоже не вносит', async () => {
    as('admin');
    expect((await api.patientSummary('p-smirnova')).patient.healthForm).toBeUndefined();
    await expect(api.saveHealthForm('p-lebedev', formWith({}, meta).answers)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('assistant');
    await expect(api.saveHealthForm('p-lebedev', formWith({}, meta).answers)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('врач заполняет с пациентом: проблемы становятся медпредупреждением, документ — заполненным', async () => {
    as('doctor', 'Орлова Т. А.');
    expect((await api.patientSummary('p-lebedev')).hasMedicalAlert).toBe(false);
    await expect(api.saveHealthForm('p-lebedev', { asthma: { value: 'yes' } })).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.saveHealthForm('p-lebedev', formWith({ allergy_drugs: 'пенициллин' }, meta).answers);
    const s = await api.patientSummary('p-lebedev');
    expect(s.patient.medicalAlerts).toEqual(['Аллергия на лекарства: пенициллин']);
    expect(s.markers).toContain('medical');
    expect(s.patient.healthForm?.confirmedBy).toBe('Орлова Т. А.');
    expect(s.patient.documents.find((d) => d.kind === 'health_form')?.signedAt).toBeTruthy();
  });

  it('онлайн-анкету врач подтверждает', async () => {
    as('doctor', 'Орлова Т. А.');
    expect((await api.patientSummary('p-kovaleva')).patient.healthForm?.confirmedAt).toBeUndefined();
    await expect(api.confirmHealthForm('p-kovaleva', 0)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await api.confirmHealthForm('p-kovaleva', 1);
    expect((await api.patientSummary('p-kovaleva')).patient.healthForm?.confirmedBy).toBe('Орлова Т. А.');
  });

  it('предупреждение врача не пропадает после новой анкеты и снимается только с причиной', async () => {
    as('admin');
    await expect(api.addDoctorAlert('p-kovaleva', 'Обморок')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('doctor', 'Орлова Т. А.');
    const { id } = await api.addDoctorAlert('p-kovaleva', 'Обморок при анестезии');
    await api.saveHealthForm('p-kovaleva', formWith({ thyroid: true }, meta).answers);
    expect((await api.patientSummary('p-kovaleva')).patient.medicalAlerts).toEqual(['Болезнь щитовидной железы', 'Обморок при анестезии']);
    await expect(api.removeDoctorAlert('p-kovaleva', id, ' ')).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.removeDoctorAlert('p-kovaleva', id, 'Ошибка');
    expect((await api.patientSummary('p-kovaleva')).patient.medicalAlerts).toEqual(['Болезнь щитовидной железы']);
  });

  it('данные, которые пациент ввёл сам, принимает тот, кто правит карточку, в неё идут только отмеченные', async () => {
    for (const role of ['accountant', 'assistant'] as const) {
      as(role);
      await expect(api.patientSummary('p-lebedev')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    }
    as('operator');
    expect((await api.patientSummary('p-lebedev')).submission).toBeDefined();
    as('doctor');
    const { submission, patient } = await api.patientSummary('p-lebedev');
    expect(patient.passport).toBeUndefined();
    await expect(api.reviewSubmission('p-lebedev', submission!.id, [])).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.reviewSubmission('p-lebedev', submission!.id, ['passport']);
    const after = await api.patientSummary('p-lebedev');
    expect(after.submission).toBeUndefined();
    expect(after.patient.passport).toBe('45 00 000002');
    expect(after.patient.address).toBeUndefined();
  });

  it('врач сам оформляет документы пациента из киоска и начинает приём; ассистенту карточка закрыта (решение 30.12)', async () => {
    as('assistant');
    await expect(api.patientSummary('p-lebedev')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.markDocument('p-lebedev', 'contract', 'sign')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('doctor', 'Орлова Т. А.');
    for (const kind of ['contract', 'pd_consent'] as const) await api.markDocument('p-lebedev', kind, 'sign');
    const { documents } = (await api.patientSummary('p-lebedev')).patient;
    expect(documents.find((d) => d.kind === 'contract')).toMatchObject({ signedBy: 'Орлова Т. А.' });
    const visit = (await api.day('2027-02-08')).appointments.find((a) => a.patientId === 'p-lebedev')!;
    expect(visit.adminDocsReady).toBe(true);
    await api.setStatus(visit.id, 'arrived', visit.version);
    as('doctor');
    await api.markDocument('p-lebedev', 'ids_therapy', 'sign');
    await api.startVisit(visit.id, { kind: 'new', title: 'Консультация' });
  });

  it('ассистент жалобы не добавляет и не закрывает', async () => {
    as('assistant');
    await expect(api.addComplaint('p-lebedev', 'Болит')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.resolveComplaint('p-lebedev', 'c1', 'x')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('ссылку на анкету без согласия на напоминания не отправить', async () => {
    as('admin');
    await expect(api.sendHealthFormLink('p-lebedev')).rejects.toMatchObject({ code: 'NO_CONSENT' });
    await api.sendHealthFormLink('p-kuznetsov');
  });
});
