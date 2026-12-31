import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RosterView } from '../../data/contract';
import type { RosterCell } from '../../domain/roster';
import { RosterSheet, type RosterSheetData } from './RosterPrint';

afterEach(cleanup);

const rooms = [{ id: 'r1', name: 'Кабинет 1' }, { id: 'r2', name: 'Кабинет 2' }];
const morning: RosterCell = { kind: 'work', position: 'doctor', shifts: [{ from: 540, to: 900, roomId: 'r2' }] };
const plan = { '2027-02-01': morning, '2027-02-02': morning, '2027-02-03': { kind: 'vacation' as const } };
const row = { employeeId: 'd1', name: 'Тестов А. Б.', position: 'doctor' as const, positionText: 'Врач, терапевт', plan, days: { ...plan, '2027-02-02': { kind: 'sick' as const } } };
const view = (p: Partial<RosterView['period']> = {}): RosterView => ({
  period: { month: '2027-02', status: 'approved', approvedAt: '2026-12-30T12:00:00+03:00', approvedBy: 'Управляющий', version: 1, ...p },
  rows: [row],
  corrections: [],
  strandedVisits: [],
});
const sheet = (p: Partial<RosterSheetData>) => {
  render(<RosterSheet form="schedule" view={view()} rooms={rooms} today="2027-02-08" clinicAddress="Адрес" {...p} />);
  return screen.getByRole('article');
};
const cells = (doc: HTMLElement) => within(doc).getAllByRole('row')[1].querySelectorAll('td');

describe('Печать графика', () => {
  it('показывает время, кабинет и место для подписи, но не выдаёт больничный', () => {
    const doc = sheet({});
    expect(cells(doc)[0]).toHaveTextContent('9–15К2');
    expect(cells(doc)[1]).toHaveTextContent('×');
    expect(cells(doc)[2]).toHaveTextContent('ОТ');
    expect(doc).toHaveTextContent('Ознакомлен');
    expect(doc).toHaveTextContent('изменённые после утверждения');
    expect(doc).not.toHaveTextContent('ольничный');
  });

  it('сотрудников без смен на листе нет', () => {
    const doc = sheet({ view: { ...view(), rows: [row, { ...row, employeeId: 'x', name: 'Пустой П. П.', plan: {}, days: {} }] } });
    expect(doc).not.toHaveTextContent('Пустой');
  });

  it('черновик помечен', () => {
    const doc = sheet({ view: view({ status: 'draft', approvedAt: undefined, approvedBy: undefined }) });
    expect(doc).toHaveTextContent('ЧЕРНОВИК, не утверждён');
    expect(doc).not.toHaveTextContent('изменённые после утверждения');
  });
});

describe('Печать табеля', () => {
  it('показывает часы, отсутствия и итоги', () => {
    const doc = sheet({ form: 'timesheet' });
    const c = [...cells(doc)].map((x) => x.textContent);
    expect(c.slice(0, 4)).toEqual(['Я6', 'Б', 'ОТ', 'В']);
    // Дней, часов, ОТ, Б, ДО, НН.
    expect(c.slice(28)).toEqual(['1', '6', '1', '1', '', '']);
    expect(doc).toHaveTextContent('Бухгалтер');
  });

  it('предупреждает, что месяц не закончен', () => {
    expect(sheet({ form: 'timesheet' })).toHaveTextContent('Дни с 8 февраля указаны по плану');
  });

  it('за закрытый месяц предупреждения нет', () => {
    expect(sheet({ form: 'timesheet', today: '2027-03-01' })).not.toHaveTextContent('Месяц не закончен');
  });
});
