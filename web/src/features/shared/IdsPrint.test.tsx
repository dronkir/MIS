import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Patient } from '../../domain/types';
import { collectIdsInterventions, idsSigner, IdsSheet, useIdsPrint, type IdsSheetData } from './IdsPrint';

const patient = {
  id: 'p1',
  lastName: 'Тестов',
  firstName: 'Тест',
  middleName: 'Тестович',
  birthDate: '1990-05-01',
  cardNo: '0001',
} as Patient;

const services = [
  { id: 's-crown', idsKind: 'ortho' as const },
  { id: 's-prep', idsKind: 'ortho' as const },
  { id: 's-caries', idsKind: 'therapy' as const },
];

const sheet: IdsSheetData = {
  kind: 'ortho',
  patient,
  doctorName: 'Орлова Татьяна Андреевна',
  date: '2027-02-05',
  clinicAddress: '[АДРЕС КЛИНИКИ]',
  interventions: [{ name: 'Коронка металлокерамическая', tooth: '46' }],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Печать ИДС из приёма', () => {
  it('в бланк попадают только услуги нужного вида, без повторов', () => {
    const got = collectIdsInterventions(
      'ortho',
      [
        { serviceId: 's-prep', name: 'Препарирование под коронку', tooth: '46' },
        { serviceId: 's-caries', name: 'Лечение кариеса', tooth: '36' },
        { serviceId: 's-crown', name: 'Коронка металлокерамическая', tooth: '46' },
        { serviceId: 's-crown', name: 'Коронка металлокерамическая', tooth: '46' },
        { serviceId: 's-crown', name: 'Коронка металлокерамическая' },
        { serviceId: 's-crown', name: 'Коронка металлокерамическая', tooth: '36' },
      ],
      services,
    );
    expect(got).toEqual([
      { name: 'Препарирование под коронку', tooth: '46' },
      { name: 'Коронка металлокерамическая', tooth: '46' },
      { name: 'Коронка металлокерамическая', tooth: '36' },
    ]);
  });

  it('до 15 лет подписывает законный представитель, с 15 — пациент', () => {
    expect(idsSigner({ ...patient, birthDate: '2012-02-06' }, '2027-02-05')).toBe('representative');
    expect(idsSigner({ ...patient, birthDate: '2012-02-05' }, '2027-02-05')).toBe('patient');
  });

  it('бланк содержит пациента, врача, вмешательства и строки подписей', () => {
    render(<IdsSheet data={sheet} />);
    const doc = screen.getByRole('article', { name: 'Бланк ИДС: ортопедия' });
    expect(doc).toHaveTextContent('Тестов Тест Тестович');
    expect(doc).toHaveTextContent('01.05.1990');
    expect(doc).toHaveTextContent('Коронка металлокерамическая, зуб 46');
    expect(doc).toHaveTextContent('Подпись пациента');
    expect(doc).toHaveTextContent('Подпись врача, Орлова Татьяна Андреевна');
    expect(doc).not.toHaveTextContent('Законный представитель');
  });

  it('для ребёнка в бланке есть представитель', () => {
    render(<IdsSheet data={{ ...sheet, patient: { ...patient, birthDate: '2018-01-01', representative: { fullName: 'Тестова Анна', document: 'паспорт' } } }} />);
    expect(screen.getByRole('article')).toHaveTextContent('Тестова Анна, паспорт');
    expect(screen.getByRole('article')).toHaveTextContent('Подпись законного представителя');
  });

  it('печатает только бланк и снимает режим печати после диалога', async () => {
    vi.useFakeTimers();
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {
      expect(document.body.dataset.print).toBe('ids');
      expect(screen.getByRole('article', { name: 'Бланк ИДС: ортопедия' })).toBeInTheDocument();
      window.dispatchEvent(new Event('afterprint'));
    });
    function Host() {
      const p = useIdsPrint();
      return (
        <>
          <button onClick={() => p.print(sheet)}>Печать ИДС</button>
          {p.portal}
        </>
      );
    }
    render(<Host />);
    await act(async () => {
      screen.getByRole('button', { name: 'Печать ИДС' }).click();
    });
    await act(async () => {
      vi.runAllTimers();
    });
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(document.body.dataset.print).toBeUndefined();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });
});
