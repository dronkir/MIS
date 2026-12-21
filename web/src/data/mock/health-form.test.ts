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
    await api.confirmHealthForm('p-kovaleva');
    expect((await api.patientSummary('p-kovaleva')).patient.healthForm?.confirmedBy).toBe('Орлова Т. А.');
  });

  it('ссылку на анкету без согласия на напоминания не отправить', async () => {
    as('admin');
    await expect(api.sendHealthFormLink('p-lebedev')).rejects.toMatchObject({ code: 'NO_CONSENT' });
    await api.sendHealthFormLink('p-kuznetsov');
  });
});
