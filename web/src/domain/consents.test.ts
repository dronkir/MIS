import { describe, expect, it } from 'vitest';
import { startGate } from './consents';
import type { Patient } from './types';

const base: Patient = {
  id: 'p', lastName: 'Тестов', firstName: 'Тест', middleName: 'Тестович', birthDate: '1990-01-01', sex: 'М',
  phone: '+7 900 000-00-00', cardNo: '1', source: '', createdAt: '2027-01-01T10:00:00+03:00', medicalAlerts: [],
  doctorAlerts: [], markers: [], complaints: [],
  reminderChannel: null, documents: [], advanceKop: 0,
};

describe('startGate (К-3: «Начать приём» без документов заблокирован)', () => {
  it('без документов закрыто всё; ИДС закрывает врач', () => {
    const gate = startGate(base, [{ idsKind: 'endo' }]);
    expect(gate.every((g) => !g.ok)).toBe(true);
    expect(gate.find((g) => g.key === 'ids_endo')?.owner).toBe('doctor');
    expect(gate.find((g) => g.key === 'contract')?.owner).toBe('arrival');
  });
  it('ИДС нужен на каждый вид вмешательства визита', () => {
    const p = { ...base, documents: [
      { kind: 'contract' as const, signedAt: 'x', scanAttached: true },
      { kind: 'pd_consent' as const, signedAt: 'x', scanAttached: true },
      { kind: 'ids_therapy' as const, signedAt: 'x', scanAttached: true },
    ] };
    const gate = startGate(p, [{ idsKind: 'therapy' }, { idsKind: 'ortho' }]);
    expect(gate.filter((g) => !g.ok).map((g) => g.key)).toEqual(['ids_ortho']);
  });
});
